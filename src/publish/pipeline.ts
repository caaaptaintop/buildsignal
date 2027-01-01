import { LostLockError } from '../scheduler/lock.js'
import { snapshotHash } from '../db/release.js'
import { existsSync, renameSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { runAiPipeline } from '../ai/index.js'
import {claimRepair,repairStatus,stopRepair,type Claim} from '../db/repairs.js'
import { collect } from '../cli/collect.js'
import { verifyPrivacy } from '../cli/verify-privacy.js'
import { createPool } from '../db/pool.js'
import { exportPublicSiteSnapshot } from '../db/snapshot.js'
import { isModelCallsEnabled } from '../shared/config.js'
import { buildSite } from '../site/build.js'
import { readManifest, stageAcceptedIssue } from './manifest.js'
import { checkedDeployment, PagesDeployError, type PagesDeployer, WranglerPagesDeployer } from './pages.js'
import { type Check, verifyRemoteDeployment } from './verify.js'

async function collectIssue(maxPages: number, scheduled:'slot'|Claim='slot',clock=()=>new Date(),owned?:()=>void) {
  const pool = createPool()
  try {
    const r = await collect({ maxPages, dryRun: false, scheduled,clock,owned }, pool)
    return { ...(r.repair?{repair:r.repair}:{}),runId: r.runId, columns: r.columns.length, published: r.columns.reduce((sum, c) => sum + c.published, 0),
      quarantined: r.columns.reduce((sum, c) => sum + c.quarantined, 0), counts: r.counts,
      fetchFailures: r.diagnostics.filter(d => d.evidence?.bodyStatus === 'fetch_failed'
        || (d.kind === 'parse_error' && Number.isInteger(d.evidence?.page))).length,
      blockedAttachments: r.http.blockedBeforeRequest + r.http.blockedAtHeaders, storageFailed: 'storageError' in r }
  } finally { await pool.end() }
}

export function blocksCollection(r:Awaited<ReturnType<typeof collectIssue>>){
  const { counts, repair } = r
  if (r.storageFailed) return true
  // 单栏、单篇问题已在采集时隔离，只有系统性故障才停发；单栏补采不套用全站比例。
  if (repair) return r.columns > 1 && repair.systemic
  return Boolean(r.blockedAttachments || r.quarantined || Object.values(counts).some(Boolean) || r.fetchFailures)
}

export function shouldStopRepair(r:Awaited<ReturnType<typeof collectIssue>>){
  return r.storageFailed || (r.repair?.blockedColumns.length ?? 0) > 0
}

// Recovery commits only the selected source data. The next regular slot handles AI and publication.
export async function repairOne(maxPages:number,clock:()=>Date,owned:()=>void){
 const pool=createPool()
 try{
  owned()
  const claim=await claimRepair(pool,clock())
  if(!claim)return null
  try{
   const repairMaxPages=claim.target!=='list'?Math.max(maxPages,2):maxPages
   const result=await collectIssue(repairMaxPages,claim,clock,owned)
   owned()
   if(shouldStopRepair(result)){
     await stopRepair(pool,claim)
     if(result.repair)Object.assign(result.repair,await repairStatus(pool))
   }
   return result
  }catch(e){
   if(!(e instanceof LostLockError)){owned();await stopRepair(pool,claim)}
   throw e
  }
 }finally{await pool.end()}
}

const safeFailureReasons = new Set([
  '读取 PostgreSQL 公开快照失败', '出刊隐私核验失败', '本地刊物模式与当前开关不一致', '构建清单模式与当前开关不一致',
  'pageSize 须为正整数', '输出目录与工作目录冲突', '输出路径须为独立目录', '静态路由超出构建目录',
  '无效的静态路由段', '快照版本或字段无效', 'siteBaseUrl 须为 HTTP(S) 站点地址', '快照时间无效',
  '快照主体字段无效', '快照主体未知或重复', '快照栏目字段无效', '快照栏目重复',
  '文章 ID 无效或重复', '文章日期无效', '文章正文或元数据无效', '文章结构化正文无效', '快照未按 publishedAt DESC, id DESC 排序',
  '文章引用未知栏目', '官网原文地址无效', '官网附件直链无效', '文章正文状态无效',
  '零模型快照含有 AI 字段', '文章分类决策字段无效', '文章 AI 字段无效', '快照栏目计数不一致',
  'AI 快照归组或日报列表无效', '事件归组字段无效或重复', '事件归组成员引用无效或重复',
  '事件归组计数不一致', '日报字段无效或重复', '日报来源引用无效或重复', '日报条目引用无效或重复',
  '日报归组成员缺少来源引用', '日报来源与条目引用不一致', '站点地图超出规范上限',
  '刊物目录类型异常', '清单文件类型异常', '首刊文件校验失败',
  '本地构建清单无效', '清单含非出刊文件或无效校验信息', '本地构建清单路由无效',
  '清单品牌资源与内置 SVG 不一致', '清单赞助码与已核验 PNG 不一致', '清单分享图与已核验 PNG 不一致',
  '清单品牌资源不完整', '清单赞助码不完整',
  'Pages 目标无效', 'Pages 部署标识无效', 'Pages 预览地址无效', 'Wrangler 部署失败或部署标识无效',
  'Wrangler 部署超时', 'Wrangler 部署鉴权失败', 'Wrangler 部署触发限流', 'Wrangler 部署网络异常',
  'Wrangler 部署接口 5xx', 'Wrangler 部署进程异常退出', 'Wrangler 部署输出无效',
  '核验地址须为 Pages 或正式站点的 HTTPS 根地址', '本地清单模型标记无效', '本地清单缺少首篇路由',
])

export class PipelineStageError extends Error {
  constructor(message: string, readonly reason?: string) { super(message) }
}

async function buildIssue(outDir: string, savedSnapshot?: string, verifiedPool?: ReturnType<typeof createPool>, briefDay?:string) {
  const pool = verifiedPool ?? createPool()
  try {
    let snapshot
    try { snapshot = await exportPublicSiteSnapshot(pool, { includeSavedAi: !!savedSnapshot }) }
    catch { throw new Error('读取 PostgreSQL 公开快照失败') }
    if (savedSnapshot && (snapshotHash(snapshot)!==savedSnapshot || !snapshot.articles.some(a=>a.decision))) throw new Error('release_snapshot_changed')
    await buildSite(snapshot, { outDir, briefDay })
  } finally { if (!verifiedPool) await pool.end() }
}

async function verifyIssuePrivacy(outDir: string, verifiedPool?: ReturnType<typeof createPool>) {
  const pool = verifiedPool ?? createPool()
  try {
    const privacy = await verifyPrivacy(outDir, pool)
    if (privacy.errors > 0) throw new Error('出刊隐私核验失败')
  } finally { if (!verifiedPool) await pool.end() }
}

const softAiErrorPattern = /^(?:decide|enrich)\/(?:invalid_decision|invalid_output|invalid_json|invalid_score|timeout|request_failed|http_5\d\d|attachment_transient|ungrounded|private_email|private_contact|invalid_key_points|boilerplate_enrichment|image_upload_disabled)$/
const validAiErrorKey = /^(?:decide|enrich|cluster|brief|pipeline)\/[a-z0-9_]+$/

function sanitizeAiErrors(raw: Record<string, number> | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [key, count] of Object.entries(raw ?? {})) {
    if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) continue
    const safeKey = validAiErrorKey.test(key) ? key : 'unknown_error'
    out[safeKey] = (out[safeKey] ?? 0) + count
  }
  return out
}

function isSystemicAiFailure(errors: Record<string, number>, decided: number, enriched: number): boolean {
  const entries = Object.entries(errors)
  if (!entries.length) return false
  if (decided + enriched <= 0) return true
  if (entries.some(([key]) => !softAiErrorPattern.test(key))) return true
  const decideErrors = entries.filter(([key]) => key.startsWith('decide/')).reduce((n, [, count]) => n + count, 0)
  const enrichErrors = entries.filter(([key]) => key.startsWith('enrich/')).reduce((n, [, count]) => n + count, 0)
  if (decideErrors > 0 && (decided === 0 || (decideErrors >= 3 && decideErrors > decided))) return true
  if (enrichErrors > 0 && (enriched === 0 || (enrichErrors >= 3 && enrichErrors > enriched))) return true
  return false
}

export interface Publication {
  collect: Awaited<ReturnType<typeof collectIssue>> | null
  collectionCompletedAt?: string
  ai?: {
    degraded: boolean
    failed: boolean
    budgetExhausted: boolean
    decided: number
    enriched: number
    calls: number
    errors: Record<string, number>
  } | null
  build: { buildId: string; articles: number; files: number } | null
  deploy: { projectName: string; deploymentId: string | null; previewUrl: string | null; verified: boolean; checks: Check[] }
}
export interface PublishOptions {
  projectName: string; branch: string; maxPages: number; skipCollect?: boolean; skipEnrich?: boolean; skipBuild?: boolean
  briefDay?:string; clock?:()=>Date; dryRun?: boolean; commitMessage?: string; savedSnapshot?: string
}
export interface Services {
  savedPool?: ReturnType<typeof createPool>
  collect?: typeof collectIssue
  runAiPipeline?: typeof runAiPipeline
  build?: typeof buildIssue
  verifyPrivacy?: typeof verifyIssuePrivacy
  deployer?: PagesDeployer
  deployRetries?: number
  deployRetryDelayMs?: number
  verifyRetryDelayMs?: number
  fetcher?: typeof fetch
}

export async function publishIssue(options: PublishOptions, report: Publication, owned: <T>(fn: () => T) => T,
  services: Services = {}, outDir = resolve('dist-site')) {
  const modelCallsEnabled = isModelCallsEnabled()
  const saved = options.savedSnapshot
  if (saved !== undefined && (!/^[a-f0-9]{64}$/.test(saved) || modelCallsEnabled || !options.skipCollect ||
    !options.skipEnrich || options.skipBuild || options.projectName!=='construction-watch' || options.branch!=='main')) {
    throw new Error('invalid_saved_release')
  }
  if (options.dryRun && !options.skipBuild && !saved) return
  const workRoot = join(dirname(outDir), 'var', 'builds')
  await mkdir(workRoot, { recursive: true })
  const work = await mkdtemp(join(workRoot, 'issue-'))
  const stage = join(work, 'site')
  const previous = join(work, 'previous')
  let step = options.skipBuild ? '复用本地刊物' : '采集'
  try {
    const accepted = options.skipBuild ? await stageAcceptedIssue(outDir, stage) : null
    if (accepted && accepted.modelCallsEnabled !== modelCallsEnabled) throw new Error('本地刊物模式与当前开关不一致')
    if (!options.skipCollect && !options.dryRun) {
      step = '采集'
      report.collect = await (services.collect ?? collectIssue)(options.maxPages,'slot',options.clock,()=>owned(()=>{}))
      if (blocksCollection(report.collect)) throw new Error()
      report.collectionCompletedAt = (options.clock ?? (() => new Date()))().toISOString()
    }
    if (modelCallsEnabled && !options.skipEnrich && !options.dryRun) {
      owned(() => {})
      let failed = false, budgetExhausted = false, decided = 0, enriched = 0, calls = 0
      let errors: Record<string, number> = {}
      try {
        const run = services.runAiPipeline ?? (await import('../ai/index.js')).runAiPipeline
        const ai = await run({ briefDate: options.briefDay, recentOnly: true })
        if (!ai.modelCallsEnabled) {
          failed = true
        } else {
          decided = ai.decided ?? 0
          enriched = ai.enriched ?? 0
          calls = ai.calls ?? 0
          errors = sanitizeAiErrors(ai.errors)
          failed = isSystemicAiFailure(errors, decided, enriched)
          budgetExhausted = ai.budgetExhausted
        }
      } catch (error) {
        if (error instanceof LostLockError) throw error
        failed = true
      }
      report.ai = { degraded: failed || budgetExhausted, failed, budgetExhausted, decided, enriched, calls, errors }
    }
    step = options.skipBuild ? '复用本地刊物' : '构建'
    if (saved) {
      owned(()=>{})
      await buildIssue(stage,saved,services.savedPool,options.briefDay)
    } else if (!accepted) await (services.build ?? buildIssue)(stage,undefined,undefined,options.briefDay)
    const manifest = accepted ?? await readManifest(join(stage, 'build-manifest.json'))
    if (manifest.modelCallsEnabled !== (modelCallsEnabled || !!saved)) throw new Error('构建清单模式与当前开关不一致')
    report.build = { buildId: manifest.buildId, articles: manifest.counts.articles, files: manifest.counts.files }
    if (options.dryRun && !saved) return
    step = '隐私核验'
    if (saved) await verifyIssuePrivacy(stage,services.savedPool)
    else await (services.verifyPrivacy ?? verifyIssuePrivacy)(stage)
    if (options.dryRun) return
    step = 'Pages 部署'
    const deployer = services.deployer ?? new WranglerPagesDeployer()
    const maxDeployRetries = services.deployRetries ?? 2
    const retryDelayMs = services.deployRetryDelayMs ?? 5_000
    let result
    for (let attempt = 0; ; attempt++) {
      owned(() => {})
      try {
        result = await deployer.deploy({ outDir: stage,
          projectName: options.projectName, branch: options.branch, commitMessage: options.commitMessage })
        break
      } catch (error) {
        if (!(error instanceof PagesDeployError) || !error.retryable || attempt >= maxDeployRetries) throw error
        if (retryDelayMs > 0) await new Promise(resolve => setTimeout(resolve, retryDelayMs * (attempt + 1)))
      }
    }
    const deployment = checkedDeployment(result.deploymentId, result.previewUrl, options.projectName)
    Object.assign(report.deploy, deployment)
    step = '远端产物核验'
    const verified = await verifyRemoteDeployment(deployment.previewUrl, manifest, services.fetcher, services.verifyRetryDelayMs)
    report.deploy.checks = verified.checks
    report.deploy.verified = verified.verified
    if (!verified.verified) throw new Error()
    if (!options.skipBuild) {
      step = '本地刊物替换'
      owned(() => {
        if (existsSync(outDir)) renameSync(outDir, previous)
        try { renameSync(stage, outDir) }
        catch (error) {
          if (existsSync(previous)) renameSync(previous, outDir)
          throw error
        }
      })
    }
  } catch (error) {
    if (error instanceof LostLockError) throw error
    const reason = error instanceof Error && safeFailureReasons.has(error.message) ? error.message : undefined
    throw new PipelineStageError(step + '失败', reason)
  }
  finally {
    // 如果回滚自身失败，保留上一期目录供恢复。
    if (!existsSync(previous) || existsSync(outDir)) await rm(work, { recursive: true, force: true })
  }
}
