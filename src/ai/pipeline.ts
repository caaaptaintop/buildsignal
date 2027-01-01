import pg from 'pg'
import type { AttachmentResult } from './attachments.js'
import { Budget } from './budget.js'
import { AiClient } from './client.js'
import { clusterEvents } from './cluster.js'
import { decideArticle, pendingDecisions, type DecisionArticle } from './decision.js'
import { enrichArticle, pendingArticles, type EnrichableArticle } from './enrich.js'
import { TransientAttachmentError } from '../shared/attachment-policy.js'
import { AiRunState } from './run-state.js'
import { AiError, beijingDay, hash, isProviderLimit, limit } from './types.js'

export interface AiOptions {
  dryRun?: boolean
  maxDecisions?: number
  decisionsOnly?: boolean
  maxArticles?: number
  dailyCap?: number
  recentOnly?: boolean
  briefDate?: string
  skipCluster?: boolean
  forceCluster?: boolean
  skipBrief?: boolean
  forceBrief?: boolean
}
interface Services { env?: NodeJS.ProcessEnv; pool?: pg.Pool; fetch?: typeof fetch }
const samples: DecisionArticle[] = ([
  {
    id: 1, sourceId: 'official-mohurd', publisher: '住房和城乡建设部', publishedAt: '2026-12-10', title: '既有住宅节能改造技术导则公开征求意见',
    bodyParagraphs: ['住建部门公布既有住宅节能改造技术导则征求意见稿。', '公众可以围绕外墙保温和门窗改造提交书面意见。'],
  },
  {
    id: 2, sourceId: 'official-beijing', publisher: '北京市住房和城乡建设委员会', publishedAt: '2026-12-10', title: '启动智能建造示范项目申报',
    bodyParagraphs: ['住建部门组织智能建造示范项目申报。', '申报材料包括项目概况和建筑机器人应用说明。'],
  },
] as const).map(a => ({ ...a, bodyParagraphs: [...a.bodyParagraphs], contentHash: hash(a), attachments: [], allowedAttachmentHosts: [] }))

export async function runAiPipeline(options: AiOptions = {}, services: Services = {}) {
  const env = services.env ?? process.env
  if (env.MODEL_CALLS_ENABLED !== 'true') return { modelCallsEnabled: false, skipped: true } as const
  const day = options.briefDate ?? beijingDay()
  const recentDay = options.recentOnly ? day : undefined
  const date = new Date(day + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== day) throw new AiError('invalid_brief_date')
  const capped = (v: unknown, setting: string | undefined, fallback: number) => {
    const configured = limit(setting, fallback)
    const requested = limit(v, configured)
    return setting === undefined ? requested : Math.min(configured, requested)
  }
  const max = capped(options.maxArticles, env.LLM_RUN_MAX_ARTICLES, 80)
  const maxDecisions = capped(options.maxDecisions, env.LLM_RUN_MAX_DECISIONS, 200)
  const cap = capped(options.dailyCap, env.LLM_DAILY_MAX_CALLS, Infinity)
  const tokenCap = limit(env.LLM_DAILY_MAX_TOKENS, Infinity)
  const pool = options.dryRun ? undefined : services.pool ?? new pg.Pool({ connectionString: env.DATABASE_URL ?? 'postgres://localhost:5432/construction_watch' })
  const budget = new Budget(cap, pool, tokenCap), client = new AiClient(budget, env, services.fetch)
  let state: AiRunState | undefined
  const errors: Record<string, number> = {}, errorDetails: Record<string, number> = {}, models: Record<string, number> = {}
  const decisionStats: { decided?: number; decisionLimitReached?: boolean } = { decided: 0, decisionLimitReached: false }
  let enriched = 0, unchanged = 0, articleLimitReached = false
  let cluster: Awaited<ReturnType<typeof clusterEvents>> = { skipped: true, groups: 0 }
  const brief = { skipped: true, reason: options.skipBrief || options.decisionsOnly ? 'not_requested' : 'local_build' }
  function record(step: string, e: unknown) {
    if (e instanceof AiError && e.code === 'budget_exhausted') return
    if (isProviderLimit(e)) budget.exhausted = true
    const key = step + '/' + (e instanceof AiError ? e.code : 'step_failed')
    errors[key] = (errors[key] ?? 0) + 1
    if (e instanceof AiError && e.detail) {
      const detailKey = key + ':' + e.detail
      errorDetails[detailKey] = (errorDetails[detailKey] ?? 0) + 1
    }
  }
  function countModel(result: { provider: string; model: string }) {
    const key = result.provider + '/' + result.model
    models[key] = (models[key] ?? 0) + 1
  }
  try {
    if (pool && !options.decisionsOnly && !budget.exhausted) state = new AiRunState(env)
    const dryL2: EnrichableArticle[] = []
    const reviewedAttachments = new Map<string, AttachmentResult>()
    const backlog = pool && !options.decisionsOnly ? await pendingArticles(pool, 1, state?.blockedEnrichments(), recentDay) : []
    const remaining = await budget.remainingCalls()
    const reservedEnrich = backlog.length ? Math.min(40, Math.floor(remaining * 0.4)) : 0
    const decisionAllowance = Math.min(maxDecisions, Math.max(0, remaining - reservedEnrich))
    const attachmentKey = (a: DecisionArticle) => hash([a.id, a.contentHash, [...a.allowedAttachmentHosts].sort()])
    if (!budget.exhausted) try {
      const pending = pool ? await pendingDecisions(pool, decisionAllowance + 1, recentDay) : samples
      decisionStats.decisionLimitReached = pending.length > decisionAllowance
      for (const a of pending.slice(0, decisionAllowance)) {
        if (budget.exhausted) break
        try {
          const result = await decideArticle(client, a, pool, services.fetch)
          if (!result) { unchanged++; continue }
          decisionStats.decided = (decisionStats.decided ?? 0) + 1
          countModel(result)
          if (result.attachment && !options.decisionsOnly) reviewedAttachments.set(attachmentKey(a), result.attachment)
          if (!pool && result.value.tier === 'L2') dryL2.push({ ...a, ...result.value, enrichmentHash: a.contentHash })
        } catch (e) { record('decide', e) }
      }
    } catch (e) { record('decide', e) }

    if (!budget.exhausted && !options.decisionsOnly) try {
      const pending = pool ? await pendingArticles(pool, max + 1, state?.blockedEnrichments(), recentDay) : dryL2
      articleLimitReached = pending.length > max
      for (const a of pending.slice(0, max)) {
        if (budget.exhausted) break
        const key = a.id + ':' + a.enrichmentHash
        const lease = state?.claimEnrichment(key)
        if (state && lease === undefined) continue
        const before = budget.calls
        let outcome: 'saved' | 'failed' | 'not_sent' = 'saved'
        try {
          const result = await enrichArticle(client, a, pool, services.fetch, reviewedAttachments.get(attachmentKey(a)))
          if (!result) { unchanged++; continue }
          enriched++
          countModel(result)
        } catch (e) {
          outcome = e instanceof TransientAttachmentError ? 'failed' : budget.calls > before && !isProviderLimit(e) ? 'failed' : 'not_sent'
          if (e instanceof TransientAttachmentError) errors['enrich/attachment_transient'] = (errors['enrich/attachment_transient'] ?? 0) + 1
          else record('enrich', e)
        } finally {
          if (lease !== undefined) state?.finishEnrichment(key, lease, outcome)
        }
      }
    } catch (e) { record('enrich', e) }
    if (pool && !budget.exhausted && !options.decisionsOnly && !options.skipCluster) {
      try { cluster = await clusterEvents(pool, client, day, { state, enriched, force: options.forceCluster }) } catch (e) { record('cluster', e) }
    }
    return {
      modelCallsEnabled: true, skipped: false, dryRun: !!options.dryRun, date: day, ...decisionStats, enriched, unchanged, models,
      calls: budget.calls, budgetExhausted: budget.exhausted || articleLimitReached || !!decisionStats.decisionLimitReached,
      dailyLimitReached: budget.exhausted, articleLimitReached, cluster, brief, errors,
      ...(Object.keys(errorDetails).length ? { errorDetails } : {}),
    } as const
  } finally {
    state?.close()
    if (pool && !services.pool) await pool.end()
  }
}
