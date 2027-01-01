import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { parseCollectArgs } from './collect.js'
import { receiptForLog, tick } from '../scheduler/tick.js'
import { dueSlots } from '../scheduler/slots.js'

function catchupNeedsExtraPages(now: number, statePath: string) {
  try {
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as { lastSuccessSlotKey?: string|null; firstPendingSlotKey?: string|null }
    const slots = dueSlots(new Date(now), state.lastSuccessSlotKey ?? null, state.firstPendingSlotKey ?? null)
    // Only expand to page 2 when genuinely missing an entire slot, not on a same-slot retry.
    return slots.length > 1
  } catch { return false }
}

export async function runTick(once = false) {
  const { values } = parseArgs({ options: {
    now: { type: 'string' }, force: { type: 'boolean' }, manual: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    'max-pages': { type: 'string' }, 'state-path': { type: 'string' }, 'project-name': { type: 'string' },
    branch: { type: 'string' }, 'skip-collect': { type: 'boolean' }, 'skip-enrich': { type: 'boolean' }, 'skip-build': { type: 'boolean' },
    'commit-message': { type: 'string' }, verbose: { type: 'boolean' },
    ...(once && { republish: { type: 'boolean' as const } }),
  } })
  const base = Date.now()
  const now = values.now === undefined ? base : Date.parse(values.now)
  if (!Number.isFinite(now) || (values.now && !/(?:Z|[+-]\d\d:\d\d)$/i.test(values.now))) throw new Error('--now 需要带时区的 ISO 时间')
  const statePath = values['state-path'] ?? process.env.SCHEDULER_STATE_PATH ?? 'var/scheduler/state.json'
  const configuredPages = values['max-pages'] ?? process.env.COLLECT_MAX_PAGES ?? '1'
  const parsedPages = parseCollectArgs(['--max-pages', configuredPages]).maxPages
  const maxPages = values['max-pages'] === undefined && !once && !values.manual && catchupNeedsExtraPages(now, statePath) && parsedPages < 2 ? 2 : parsedPages
  const report = await tick({ projectName: values['project-name'] ?? process.env.CF_PAGES_PROJECT_NAME ?? 'construction-watch',
    branch: values.branch ?? process.env.CF_PAGES_BRANCH ?? 'main', maxPages, manual: once || values.manual,
    force: values.force, republish: once && values.republish === true, dryRun: values['dry-run'],
    skipCollect: values['skip-collect'], skipBuild: values['skip-build'],
    skipEnrich: values['skip-enrich'], runStartedAt: new Date(now), statePath,
    commitMessage: values['commit-message'], clock: () => new Date(now + (Date.now() - base)) })
  const skipped = report.status === 'skipped_already_published'
    || report.status === 'skipped_locked'
    || report.status === 'skipped_backoff'
  if (!skipped || values.verbose) console.log(JSON.stringify(receiptForLog(report)))
  const repair=report.collect?.repair
  if(repair?.blocked.length){
    console.error(JSON.stringify({alert:'采集阻断',codes:repair.blocked,columns:repair.blockedColumns}))
  }
  if(repair?.quarantined.length){
    console.error(JSON.stringify({alert:'单篇内容未通过校验',columns:repair.quarantined}))
  }
  for(const issue of repair?.alerts??[]){
    console.error(JSON.stringify({alert:'采集连续失败或暂停补采',...issue}))
  }
  if (report.status === 'failed') process.exitCode = 1
}

export function commandError(error: unknown) {
  const known = ['MODEL_CALLS_ENABLED 仅支持 true 或 false', '--now 需要带时区的 ISO 时间', '--max-pages 需要正整数', '调度状态无效']
  const message = error instanceof Error && known.includes(error.message) ? error.message : '参数、状态或文件操作失败'
  console.error(JSON.stringify({ modelCallsEnabled: false, status: 'failed', error: message }))
  process.exitCode = 1
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) runTick().catch(commandError)
