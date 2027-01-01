import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { validProject } from '../publish/pages.js'
import { repairOne,blocksCollection,PipelineStageError, type Publication, type PublishOptions, type Services, publishIssue } from '../publish/pipeline.js'
import { isModelCallsEnabled } from '../shared/config.js'
import { acquireLock, LostLockError } from './lock.js'
import { CredentialFailure, publisherCredentials } from './credentials.js'
import { dueSlots, slotTime } from './slots.js'

interface State {
  credentialsBlocked?: boolean
  blockedNeedsGoogle?: boolean
  lastSuccessSlotKey: string | null; lastSuccessAt: string | null; lastAttemptAt: string | null
  firstPendingSlotKey: string | null; consecutiveFailures: number; nextRetryAt: string | null; lastBuildId: string | null
  lastDeploymentId: string | null; lastPreviewUrl: string | null; lastReceiptId: string | null
  collectionCompletedAt: string | null; collectionCompletedSlotKey: string | null; collectionCompletedMaxPages: number | null
}
const initial: State = { lastSuccessSlotKey: null, lastSuccessAt: null, lastAttemptAt: null, consecutiveFailures: 0,
  firstPendingSlotKey: null, nextRetryAt: null, lastBuildId: null, lastDeploymentId: null, lastPreviewUrl: null, lastReceiptId: null,
  collectionCompletedAt: null, collectionCompletedSlotKey: null, collectionCompletedMaxPages: null }
function parseState(raw: string): Partial<State> {
  try {
    const s = JSON.parse(raw)
    if (!s || typeof s !== 'object' || Array.isArray(s) || !('lastSuccessSlotKey' in s)
      || [s.lastSuccessSlotKey, s.firstPendingSlotKey, s.collectionCompletedSlotKey].some(key => key != null && (!/^\d{4}-\d{2}-\d{2}@(07|12|20):00$/.test(key)
      || !Number.isFinite(slotTime(key))))
      || !Number.isSafeInteger(s.consecutiveFailures ?? 0) || (s.consecutiveFailures ?? 0) < 0
      || (s.collectionCompletedAt != null && (typeof s.collectionCompletedAt !== 'string'
        || !Number.isFinite(Date.parse(s.collectionCompletedAt))))
      || (s.nextRetryAt != null && !Number.isFinite(Date.parse(s.nextRetryAt)))) throw new Error()
    return s
  } catch { throw new Error('调度状态无效') }
}
function readState(path: string): State {
  try {
    return { ...initial, ...parseState(readFileSync(path, 'utf8')) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...initial }
    throw new Error('调度状态无效')
  }
}

function writeState(path: string, state: object, id: string) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.' + id + '.tmp'
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(tmp, path)
}

export function resumeCredentials(root: string) {
  const dir = join(root, 'var/scheduler')
  const path = join(dir, 'state.json')
  const lock = acquireLock(join(dir, 'publish.lock'), null)
  if (!lock) throw new Error('发布锁被占用')
  try {
    const raw = readFileSync(path, 'utf8')
    const state = parseState(raw)
    if (state.credentialsBlocked === undefined || state.credentialsBlocked === false) return null
    if (state.credentialsBlocked !== true) throw new Error('调度状态无效')
    publisherCredentials(true)
    return lock.owned(() => {
      if (readFileSync(path, 'utf8') !== raw) throw new Error('调度状态已变化')
      const id = randomUUID()
      const backup = path + '.' + id + '.bak'
      writeFileSync(backup, raw, { flag: 'wx', mode: 0o600 })
      delete state.credentialsBlocked
      delete state.blockedNeedsGoogle
      writeState(path, state, id)
      return backup
    })
  } finally { lock.release() }
}

interface Receipt extends Publication {
  receiptId: string; triggerReason: 'manual' | 'scheduled' | 'catchup' | 'repair'; slotKey: string | null
  coveredMissedSlots: string[]; startedAt: string; finishedAt: string; modelCallsEnabled: boolean
  resumed: boolean
  status: 'success' | 'repaired' | 'repair_pending' | 'failed' | 'skipped_locked' | 'skipped_already_published' | 'skipped_backoff' | 'dry_run'
  error: string | null
  errorReason?: string
}

interface TickOptions extends PublishOptions {
  force?: boolean; manual?: boolean; republish?: boolean; runStartedAt?: Date; clock?: () => Date; statePath?: string; receiptsDir?: string
  priorBuild?: string; outDir?: string; backoffMs?: readonly number[]
}

export function receiptForLog(receipt: Receipt) {
  return { ...receipt, deploy: { ...receipt.deploy, deploymentId: null, previewUrl: null } }
}

export async function tick(options: TickOptions, services: Services = {}) {
  const modelCallsEnabled = isModelCallsEnabled()
  if (!validProject(options.projectName) || !options.branch || !Number.isSafeInteger(options.maxPages)
    || options.maxPages <= 0) throw new Error('发布参数无效')
  const clock = options.clock ?? (() => new Date())
  const started = options.runStartedAt ?? clock()
  const statePath = options.statePath ?? process.env.SCHEDULER_STATE_PATH ?? 'var/scheduler/state.json'
  const receipts = options.receiptsDir ?? 'var/receipts'
  const lockPath = join(dirname(options.outDir ?? 'dist-site'), 'var/scheduler/publish.lock')
  const receipt: Receipt = { receiptId: randomUUID(), triggerReason: 'manual', slotKey: null, coveredMissedSlots: [], resumed: false,
    startedAt: started.toISOString(), finishedAt: '', modelCallsEnabled, collect: null, ...(modelCallsEnabled && { ai: null }), build: null,
    deploy: { projectName: options.projectName, deploymentId: null, previewUrl: null, verified: false, checks: [] },
    status: 'failed', error: null }
  const skippedStatuses = new Set<Receipt['status']>(['skipped_already_published', 'skipped_locked', 'skipped_backoff'])
  const uuidReceiptFile = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i
  function pruneOldReceipts(currentFile: string) {
    const cutoffMs = Date.now() - 30 * 24 * 60 * 60_000
    let entries: string[]
    try { entries = readdirSync(receipts) } catch { return }
    for (const name of entries) {
      if (!uuidReceiptFile.test(name) || name === currentFile) continue
      const full = join(receipts, name)
      try {
        const st = statSync(full)
        if (st.isFile() && st.mtimeMs < cutoffMs) unlinkSync(full)
      } catch { /* 并发清理或已删除时忽略 */ }
    }
  }
  function finish(status: Receipt['status']) {
    receipt.status = status
    receipt.finishedAt = clock().toISOString()
    if (skippedStatuses.has(status)) return receipt
    const json = JSON.stringify(receipt)
    const fileName = receipt.receiptId + '.json'
    mkdirSync(receipts, { recursive: true })
    writeFileSync(join(receipts, fileName), json + '\n', { flag: 'wx', mode: 0o600 })
    appendFileSync(join(receipts, 'receipts.jsonl'), JSON.stringify(receiptForLog(receipt)) + '\n', { mode: 0o600 })
    pruneOldReceipts(fileName)
    return receipt
  }
  function plan(state: State) {
    const slots = dueSlots(started, state.lastSuccessSlotKey, state.firstPendingSlotKey)
    if (!slots.length && options.manual && options.republish && state.lastSuccessSlotKey
      && slotTime(state.lastSuccessSlotKey) <= +started) slots.push(state.lastSuccessSlotKey)
    receipt.coveredMissedSlots = slots
    receipt.slotKey = slots.at(-1) ?? null
    receipt.triggerReason = options.manual || options.force ? 'manual'
      : slots.length > 1 || (receipt.slotKey && +started - slotTime(receipt.slotKey) > 15 * 60_000) ? 'catchup' : 'scheduled'
  }
  plan(readState(statePath))
  const lock = acquireLock(lockPath, receipt.slotKey)
  if (!lock) return finish('skipped_locked')
  try {
    const state = readState(statePath)
    if (options.savedSnapshot !== undefined && (!options.manual || !options.republish || options.force || !options.priorBuild ||
      state.lastBuildId!==options.priorBuild || !state.lastSuccessSlotKey || state.consecutiveFailures || state.nextRetryAt ||
      state.firstPendingSlotKey || dueSlots(started,state.lastSuccessSlotKey,null).length)) {
      receipt.error='首发班次或前版已变化'
      return finish('failed')
    }
    plan(state) // 取得锁后重新读取，另一进程可能刚完成同一班。
    if (!receipt.slotKey) {
      if(options.manual||options.force||options.dryRun||options.skipCollect||options.skipBuild||options.savedSnapshot||services.collect)
        return finish('skipped_already_published')
      try {
        const repair=await repairOne(options.maxPages,clock,()=>lock.owned(()=>{}))
        if(!repair)return finish('skipped_already_published')
        receipt.triggerReason='repair'
        receipt.collect=repair
        if(blocksCollection(repair)){receipt.error='补采阻断';return finish('failed')}
        return finish(repair.repair?.cleared?'repaired':'repair_pending')
      } catch(error) {
        if(error instanceof LostLockError)throw error
        receipt.triggerReason='repair';receipt.error='补采队列失败';return finish('failed')
      }
    }
    const useOp = process.env.PUBLISH_CREDENTIALS === '1password' && !options.dryRun
    // 已有的人工阻断只能在重新核验通过后解除。
    if (useOp && state.credentialsBlocked && !options.manual) return finish('skipped_backoff')
    if (!options.force && state.nextRetryAt && +started < Date.parse(state.nextRetryAt)) return finish('skipped_backoff')

    const completedAt = state.collectionCompletedAt ? Date.parse(state.collectionCompletedAt) : NaN
    const resumed = !options.force && !options.manual && !options.skipCollect && receipt.slotKey !== null
      && state.collectionCompletedSlotKey === receipt.slotKey && Number.isFinite(completedAt)
      && (state.collectionCompletedMaxPages ?? 0) >= options.maxPages
      && +started >= completedAt! && +started - completedAt! < 90 * 60_000
    if (resumed) receipt.resumed = true
    const publishOptions = resumed ? { ...options, skipCollect: true } : options
    const restore = new Map<string, string | undefined>()
    try {
      if (useOp) {
        const needGoogle = modelCallsEnabled && !options.skipEnrich
        let credentials
        try {
          credentials = publisherCredentials(needGoogle)
        } catch (error) {
          if (error instanceof CredentialFailure) receipt.errorReason = error.reason
          if (!(error instanceof CredentialFailure && error.retryable)) {
            if (!state.credentialsBlocked || needGoogle) state.blockedNeedsGoogle = needGoogle
            state.credentialsBlocked = true
          }
          throw error
        }
        // 历史阻断没有记录核验范围，按双凭据处理。
        if (needGoogle || state.blockedNeedsGoogle === false) {
          delete state.credentialsBlocked
          delete state.blockedNeedsGoogle
        }
        for (const [name, value] of Object.entries(credentials)) {
          restore.set(name, process.env[name])
          process.env[name] = value
        }
      }
      await publishIssue({...publishOptions,briefDay:options.savedSnapshot ? undefined : receipt.slotKey.slice(0,10)}, receipt, lock.owned, services, options.outDir)
    } catch (error) {
      if (error instanceof LostLockError) throw error
      // 发布流水线对下游错误只公开阶段名与白名单安全原因，文件系统等未知异常不写原文。
      const message = error instanceof Error ? error.message : ''
      receipt.error = /^(采集|构建|复用本地刊物|隐私核验|Pages 部署|远端产物核验|本地刊物替换)失败$/.test(message) ? message : '发布失败'
      if (state.credentialsBlocked && error instanceof CredentialFailure) receipt.error = '1Password 凭据核验失败，自动重试已暂停'
      else if (error instanceof CredentialFailure) receipt.error = error.reason === 'timeout'
        ? '1Password 取密超时，将自动重试' : '1Password 读取失败，将自动重试'
      if (error instanceof PipelineStageError && error.reason) receipt.errorReason = error.reason
    } finally {
      for (const [name, value] of restore) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
    if (options.dryRun) return finish(receipt.error ? 'failed' : 'dry_run')
    if (!receipt.error && !receipt.deploy.verified) receipt.error = '远端产物核验失败'
    if (options.savedSnapshot && receipt.error) return finish('failed')
    return lock.owned(() => {
      finish(receipt.error ? 'failed' : 'success')
      state.lastAttemptAt = receipt.startedAt
      state.lastReceiptId = receipt.receiptId
      if (receipt.status === 'success') {
        Object.assign(state, { lastSuccessSlotKey: receipt.slotKey, lastSuccessAt: receipt.finishedAt,
          consecutiveFailures: 0, nextRetryAt: null, firstPendingSlotKey: null, lastBuildId: receipt.build!.buildId,
          lastDeploymentId: receipt.deploy.deploymentId, lastPreviewUrl: receipt.deploy.previewUrl,
          collectionCompletedAt: null, collectionCompletedSlotKey: null, collectionCompletedMaxPages: null })
      } else {
        const delays = options.backoffMs ?? [120_000, 300_000, 900_000, 1_800_000]
        if (!state.lastSuccessSlotKey) state.firstPendingSlotKey ??= receipt.coveredMissedSlots[0]
        state.consecutiveFailures++
        state.nextRetryAt = new Date(Date.parse(receipt.finishedAt) + delays[Math.min(state.consecutiveFailures, delays.length) - 1]).toISOString()
        if (receipt.collect && receipt.collectionCompletedAt && receipt.slotKey) {
          state.collectionCompletedAt = receipt.collectionCompletedAt
          state.collectionCompletedSlotKey = receipt.slotKey
          state.collectionCompletedMaxPages = options.maxPages
        } else if (!receipt.resumed && !options.skipCollect) {
          state.collectionCompletedAt = null
          state.collectionCompletedSlotKey = null
          state.collectionCompletedMaxPages = null
        }
      }
      writeState(statePath, { ...state, modelCallsEnabled }, receipt.receiptId)
      return receipt
    })
  } catch (error) {
    if (!(error instanceof LostLockError)) throw error
    receipt.error = '本次发布锁已失效'
    return finish('failed')
  } finally { lock.release() }
}
