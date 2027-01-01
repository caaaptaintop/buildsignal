import pg from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { registerAdapter } from '../../src/adapters/registry.js'
import { isSystemic } from '../../src/cli/collection-gate.js'
import { collect } from '../../src/cli/collect.js'
import type { AdapterColumnResult, AdapterContext, CandidateArticle, ColumnDefinition, ColumnDiagnostic } from '../../src/contracts/index.js'
import { claimRepair, detailKey, maskKey, reconcile, repairStatus } from '../../src/db/repairs.js'
import { migrate } from '../../src/db/migrate.js'
import { LostLockError } from '../../src/scheduler/lock.js'
import { blocksCollection } from '../../src/publish/pipeline.js'
import { resolvePublicationDate } from '../../src/shared/date.js'
import { sources } from '../../src/sources/whitelist.js'

const pool = new pg.Pool({ connectionString: process.env.SNAPSHOT_TEST_DATABASE_URL ?? 'postgres://localhost:5432/construction_watch',
  max: 1, options: '-c search_path=pg_temp' })
const enabled = sources.flatMap(s => s.columns).filter(c => c.enabled)
const broken = new Set<string>()
const blank = new Set<string>()
const poison = new Set<string>()
const fetched: string[] = []
let fresh = false, retitle = '', offline = false, malformed = '', foreign = ''
const startedOrder: string[] = []
let customCollect: ((c: ColumnDefinition, ctx: AdapterContext) => Promise<AdapterColumnResult | undefined>) | undefined
const active = new Map<string, number>()
let overlap = false, peak = 0
const key = (c: Pick<ColumnDefinition, 'sourceId' | 'columnId'>) => c.sourceId + '/' + c.columnId
const url = (c: ColumnDefinition, n: number) => new URL('/test/' + c.columnId + '/t' + n + '.html', c.entryUrl).href

const article = (c: ColumnDefinition, n: number): CandidateArticle => ({
  sourceId: c.sourceId, columnId: c.columnId, title: (poison.has(key(c)) ? '\u0000' : '') + '关于开展住宅工程质量检查的通知 ' + n, publisher: '住建部门',
  originalUrl: url(c, n), ...resolvePublicationDate({ detailDate: '2026-12-01' }), bodyStatus: 'ok',
  excerptParagraphs: (blank.has(key(c)) && n === 1) || n === 3 ? [] : ['开展现场质量检查。'], attachments: [],
})

beforeAll(async () => {
  await migrate(pool)
  for (const { sourceId } of sources) registerAdapter({ sourceId, async collectColumn(c, ctx) {
    startedOrder.push(sourceId)
    if (customCollect) {
      const custom = await customCollect(c, ctx)
      if (custom) return custom
    }
    active.set(sourceId, (active.get(sourceId) ?? 0) + 1)
    if (active.get(sourceId)! > 1) overlap = true
    peak = Math.max(peak, [...active.values()].filter(Boolean).length)
    await new Promise(resolve => setTimeout(resolve, 2))
    active.set(sourceId, active.get(sourceId)! - 1)
    if (broken.has(key(c))) throw new Error('页面改版')
    const listed = fresh ? [1, 2, 3] : [1, 2]
    const wanted = listed.filter(n => !ctx.wantDetail || ctx.wantDetail(url(c, n), url(c, n) === retitle ? '（更正）关于开展住宅工程质量检查的通知 ' + n : undefined))
    fetched.push(...wanted.map(n => url(c, n)))
    const articles = wanted.map(n => article(c, n)), diagnostics: ColumnDiagnostic[] = []
    if (offline) for (const a of articles) {
      await ctx.fetchHtml(a.originalUrl).catch(() => { a.bodyStatus = 'fetch_failed'; a.excerptParagraphs = [] })
    }
    if (malformed === key(c)) articles[0].originalUrl = 'broken'
    if (foreign === key(c)) diagnostics.push({ sourceId, columnId: c.columnId, kind: 'parse_error', severity: 'warn',
      url: 'https://other.example/foreign.html', message: '列表链接不是允许的原文地址' })
    return { sourceId, columnId: c.columnId, articles, diagnostics, stats: { pagesFetched: 1, listItemsFound: listed.length,
      detailPagesFetched: articles.filter(a => a.bodyStatus !== 'fetch_failed').length } }
  } })
})
beforeEach(() => { broken.clear(); blank.clear(); poison.clear(); fetched.length = 0; startedOrder.length = 0; customCollect = undefined; fresh = false; retitle = ''; offline = false; malformed = ''; foreign = '' })
afterAll(async () => { await pool.end() })

async function slot() {
  const r = await collect({ maxPages: 1, dryRun: false, scheduled: 'slot' }, pool)
  return { r, stop: blocksCollection({ repair: r.repair, runId: r.runId, columns: r.columns.length, published: 0,
    quarantined: r.columns.reduce((n, c) => n + c.quarantined, 0), counts: r.counts, fetchFailures: 0,
    blockedAttachments: 0, storageFailed: false }) }
}

it('首班全量、次班只抓新文，满 20 小时复核；不同站点并行、同站串行且输出有序', async () => {
  const first = await slot()
  expect(first.stop).toBe(false)
  expect(fetched).toHaveLength(enabled.length * 2)
  expect(first.r.columns.map(key)).toEqual(enabled.map(key))
  expect(overlap).toBe(false)
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(8)

  fetched.length = 0
  const second = await slot()
  expect(second.stop).toBe(false)
  expect(second.r.repair!.blockedColumns).toEqual([])
  expect(fetched).toEqual([])

  await pool.query("UPDATE articles SET collected_at=clock_timestamp()-interval '21 hours' WHERE original_url=$1", [url(enabled[0], 1)])
  await slot()
  expect(fetched).toEqual([url(enabled[0], 1)])
}, 30_000)

it('单栏改版或单篇空正文不停发，历史内容保留，恢复后自动清除待补采', async () => {
  broken.add(key(enabled[0]))
  blank.add(key(enabled[5]))
  await pool.query("UPDATE articles SET collected_at=clock_timestamp()-interval '21 hours'")
  const before = (await pool.query("SELECT count(*)::int n FROM articles WHERE publication_status='published'")).rows[0].n
  const { r, stop } = await slot()
  expect(stop).toBe(false)
  expect(r.repair!.blockedColumns).toMatchObject([{ source: enabled[0].sourceId, column: enabled[0].columnId }])
  expect((await pool.query("SELECT count(*)::int n FROM articles WHERE publication_status='published'")).rows[0].n).toBe(before)
  expect((await pool.query('SELECT source_id,column_id,target FROM collection_repairs')).rows)
    .toEqual([{ source_id: enabled[0].sourceId, column_id: enabled[0].columnId, target: 'list' }])
  broken.clear()
  await slot()
  expect((await pool.query('SELECT 1 FROM collection_repairs')).rowCount).toBe(0)
}, 30_000)

it('超过四分之一栏目失败时停发，全网断开的列表失败同样计入', async () => {
  for (const c of enabled.slice(0, Math.floor(enabled.length / 4) + 1)) broken.add(key(c))
  expect((await slot()).stop).toBe(true)
  expect(isSystemic(enabled, enabled)).toBe(true)
  expect(isSystemic(enabled, [enabled[0], enabled[0]])).toBe(false)
}, 30_000)

it('单栏入库失败不拖累其他栏目，进入待补采并告警，恢复后清除', async () => {
  poison.add(key(enabled[0]))
  await pool.query("UPDATE articles SET collected_at=clock_timestamp()-interval '21 hours'")
  const { r, stop } = await slot()
  expect(stop).toBe(false)
  expect(r.repair!.blockedColumns).toMatchObject([{ column: enabled[0].columnId, reason: 'storage' }])
  expect(r.repair!.blocked).toEqual(['storage'])
  expect((await pool.query('SELECT source_id,target,last_code FROM collection_repairs')).rows)
    .toEqual([{ source_id: enabled[0].sourceId, target: 'list', last_code: 'storage' }])
  expect(fetched).toHaveLength(enabled.length * 2)
  poison.clear()
  await slot()
  expect((await pool.query('SELECT 1 FROM collection_repairs')).rowCount).toBe(0)
}, 30_000)

it('空正文等隔离结果不顶替已发布内容，也不算新近核对，并在回执里点名栏目', async () => {
  const target = url(enabled[5], 1)
  await pool.query("UPDATE articles SET collected_at=clock_timestamp()-interval '21 hours' WHERE original_url=$1", [target])
  blank.add(key(enabled[5]))
  const { r } = await slot()
  expect(r.repair!.quarantined).toEqual([{ source: enabled[5].sourceId, column: enabled[5].columnId, count: 1 }])
  expect(r.diagnostics.map(d => d.message)).toEqual(['原题或正文节选为空'])
  fetched.length = 0
  blank.clear()
  await slot()
  expect(fetched).toEqual([target])
}, 30_000)

it('锁失效后不再继续采集', async () => {
  let calls = 0
  await expect(collect({ maxPages: 1, dryRun: false, scheduled: 'slot', owned: () => { if (++calls > 3) throw new Error('lost') } }, pool))
    .rejects.toThrow('lost')
  expect(calls).toBeLessThan(enabled.length)
})

it('确认失效的死链不再告警，列表不再列出后清除', async () => {
  const { sourceId, columnId } = enabled[0]
  const run = async () => (await pool.query<{ id: number }>('INSERT INTO collect_runs DEFAULT VALUES RETURNING id')).rows[0].id
  const db = pool as never
  const dead = { sourceId, columnId, target: maskKey('dead'), code: 'http_404' }
  const slow = { sourceId, columnId, target: maskKey('slow'), code: 'timeout' }
  try {
    for (let i = 0; i < 3; i++) await reconcile(db, enabled[0], await run(), [dead, slow], [], [], true, new Date())
    expect((await repairStatus(pool)).alerts.map(a => [a.target, a.failures])).toEqual([[slow.target.slice(0, 12), 3]])
    await reconcile(db, enabled[0], await run(), [{ ...slow, code: 'http_410' }], [], [], true, new Date())
    expect((await pool.query('SELECT failures FROM collection_repairs WHERE target=$1', [slow.target])).rows).toEqual([{ failures: 1 }])
    for (let i = 0; i < 3; i++) await reconcile(db, enabled[0], await run(), [slow, dead], [], [], true, new Date())
    const claim = { ...dead, attempts: 1 }
    await reconcile(db, enabled[0], await run(), [], [], [], false, new Date(), claim)
    expect((await repairStatus(pool)).alerts).toHaveLength(1)
    await reconcile(db, enabled[0], await run(), [], [], [], true, new Date())
    expect((await pool.query('SELECT target FROM collection_repairs')).rows).toEqual([{ target: slow.target }])
  } finally { await pool.query('DELETE FROM collection_repairs') }
})

it('各栏新文全部不合格时停发，不当作没有新文', async () => {
  await slot()
  fresh = true
  const { r, stop } = await slot()
  expect(r.repair!.blockedColumns).toEqual([])
  expect(stop).toBe(true)
})

it('同一地址改了标题立即重抓', async () => {
  await slot()
  fetched.length = 0
  retitle = url(enabled[2], 2)
  await slot()
  expect(fetched).toEqual([retitle])
})

it('入库途中失锁时整栏回滚', async () => {
  await pool.query("UPDATE articles SET collected_at=clock_timestamp()-interval '21 hours'")
  const stale = async () => (await pool.query("SELECT count(*)::int n FROM articles WHERE collected_at < clock_timestamp()-interval '20 hours'")).rows[0].n
  const before = await stale()
  let calls = 0
  // 每栏依次在开始、入库前、提交前核对；让第一栏通过前两次，在提交前失锁。
  await expect(collect({ maxPages: 1, dryRun: false, scheduled: 'slot',
    owned: () => { if (++calls > 16) throw new LostLockError('lost') } }, pool)).rejects.toThrow('lost')
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(before - await stale()).toBeLessThanOrEqual(8)
  expect((await pool.query('SELECT 1 FROM collection_repairs')).rowCount).toBe(0)
}, 30_000)

it('新文详情全部断网时停发，恢复后清除待补采', async () => {
  const status = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 404, headers: { 'content-type': 'text/html' } }))
  try {
    await slot()
    await pool.query("UPDATE articles SET collected_at=clock_timestamp()-interval '21 hours' WHERE original_url LIKE '%/t1.html'")
    offline = true
    const { r, stop } = await slot()
    expect(r.repair!.blockedColumns).toEqual([])
    expect(r.repair!.pending).toBe(enabled.length)
    expect(stop).toBe(true)
    // 逐条确认过的死链不再代表断网。
    await slot()
    expect((await slot()).stop).toBe(false)
  } finally { status.mockRestore(); offline = false; await slot(); await pool.query('DELETE FROM collection_repairs') }
}, 30_000)

it('列表里的外站链接和无效地址按单篇告警，同栏正常文章照常入库', async () => {
  const [a, b] = [enabled[0], enabled[5]]
  await pool.query("UPDATE articles SET collected_at=clock_timestamp()-interval '21 hours'")
  foreign = key(a)
  malformed = key(b)
  const { r, stop } = await slot()
  expect(stop).toBe(false)
  expect(r.repair!.blockedColumns).toEqual([])
  expect(r.repair!.quarantined).toEqual([a, b].map(c => ({ source: c.sourceId, column: c.columnId, count: 1 })))
  expect(r.columns.find(x => key(x) === key(b))).toMatchObject({ published: 1, invalid: 1 })
})

it('一次 404 之后没再列出或正文为空，不会凑成三次死链', async () => {
  const c = enabled[0], target = detailKey(url(c, 1))
  const run = async () => (await pool.query<{ id: number }>('INSERT INTO collect_runs DEFAULT VALUES RETURNING id')).rows[0].id
  const row = async () => (await pool.query('SELECT failures,last_code FROM collection_repairs')).rows
  const issue = { sourceId: c.sourceId, columnId: c.columnId, target, code: 'http_404' }, claim = { ...issue, attempts: 1 }
  const db = pool as never
  try {
    await reconcile(db, c, await run(), [issue], [], [], true, new Date())
    for (let i = 0; i < 2; i++) await reconcile(db, c, await run(), [], [], [], false, new Date(), claim)
    expect(await row()).toEqual([{ failures: 1, last_code: 'http_404' }])
    await reconcile(db, c, await run(), [], [], [target], false, new Date(), claim)
    expect(await row()).toEqual([{ failures: 2, last_code: 'invalid' }])
    await pool.query("UPDATE collection_repairs SET last_code='http_404'")
    await reconcile(db, c, await run(), [], [], [target], true, new Date())
    expect(await row()).toHaveLength(1)
  } finally { await pool.query('DELETE FROM collection_repairs') }
})

it('入库报错的同时失锁，补偿记录也不提交', async () => {
  const c = enabled[0], target = detailKey(url(c, 1))
  await pool.query("INSERT INTO collection_repairs(source_id,column_id,target,failures,due_at,last_run,last_code) SELECT $1,$2,$3,1,now()-interval '1 hour',min(id),'http_404' FROM collect_runs",
    [c.sourceId, c.columnId, target])
  const claim = (await claimRepair(pool, new Date()))!
  poison.add(key(c))
  let calls = 0
  try {
    // 开始和入库前仍持锁，事务报错后失锁。
    await expect(collect({ maxPages: 1, dryRun: false, scheduled: claim, owned: () => { if (++calls > 2) throw new LostLockError('lost') } }, pool))
      .rejects.toThrow('lost')
    expect((await pool.query('SELECT failures,last_code FROM collection_repairs')).rows).toEqual([{ failures: 1, last_code: 'http_404' }])
  } finally { await pool.query('DELETE FROM collection_repairs') }
}, 30_000)

it('耗尽 3 次的非死链积压在滑出正常列表窗口超过 72 小时后自动清理，未满 72 小时与暂停/TLS 阻断项保留', async () => {
  const c = enabled[0]
  const oldRun = (await pool.query<{ id: number }>("INSERT INTO collect_runs(started_at, finished_at) VALUES (now()-interval '73 hours', now()-interval '73 hours') RETURNING id")).rows[0].id
  const recentRun = (await pool.query<{ id: number }>("INSERT INTO collect_runs(started_at, finished_at) VALUES (now()-interval '12 hours', now()-interval '12 hours') RETURNING id")).rows[0].id
  const curRun = (await pool.query<{ id: number }>('INSERT INTO collect_runs DEFAULT VALUES RETURNING id')).rows[0].id
  const staleTarget = maskKey('stale-timeout')
  const freshTarget = maskKey('recent-timeout')
  const blockedTarget = maskKey('blocked-item')
  const tlsTarget = maskKey('tls-item')
  const db = pool as never
  try {
    await pool.query(
      `INSERT INTO collection_repairs(source_id,column_id,target,failures,attempts,due_at,last_run,last_code)
       VALUES ($1,$2,$3,3,3,NULL,$4,'timeout'), ($1,$2,$5,3,3,NULL,$6,'timeout'),
              ($1,$2,$7,3,3,NULL,$4,'blocked'), ($1,$2,$8,3,3,NULL,$4,'tls_cert_expired')`,
      [c.sourceId, c.columnId, staleTarget, oldRun, freshTarget, recentRun, blockedTarget, tlsTarget],
    )
    await reconcile(db, c, curRun, [], [], [], true, new Date())
    const remaining = (await pool.query<{ target: string }>('SELECT target FROM collection_repairs ORDER BY target')).rows.map(r => r.target)
    expect(remaining).toEqual([freshTarget, blockedTarget, tlsTarget].sort())
  } finally { await pool.query('DELETE FROM collection_repairs') }
}, 30_000)

it('20h 缓存跳过（detailSkipped）不误报 outage，同时保留历史积压与本轮健康状态', async () => {
  await slot()
  const c = enabled[0]
  const target = detailKey('https://example.test/historical-leftover')
  await pool.query(
    `INSERT INTO collection_repairs(source_id,column_id,target,failures,attempts,due_at,last_run,last_code)
     SELECT $1,$2,$3,1,1,now()+interval '30 minutes',max(id),'timeout' FROM collect_runs`,
    [c.sourceId, c.columnId, target],
  )
  try {
    const { r, stop } = await slot()
    expect(stop).toBe(false)
    expect(r.repair).toMatchObject({ roundHealthy: true, outage: false, backlog: true, pending: 1 })
  } finally { await pool.query('DELETE FROM collection_repairs') }
}, 30_000)

it('单篇定向补采命中第 1 页即早停不翻第 2 页，未命中才探第 2 页；单栏失败不触发一击熔断', async () => {
  const c = enabled[0]
  const page1Target = detailKey(url(c, 1))
  const page2Url = url(c, 99)
  const page2Target = detailKey(page2Url)
  const seenMaxPages: number[] = []
  customCollect = async (col, ctx) => {
    if (col.sourceId !== c.sourceId || col.columnId !== c.columnId) return undefined
    seenMaxPages.push(ctx.maxPages)
    const list = ctx.maxPages >= 2
      ? [{ n: 1, u: url(col, 1) }, { n: 2, u: page2Url }]
      : [{ n: 1, u: url(col, 1) }]
    const wanted = list.filter(item => !ctx.wantDetail || ctx.wantDetail(item.u))
    return {
      sourceId: col.sourceId,
      columnId: col.columnId,
      articles: wanted.map(item => ({ ...article(col, item.n), originalUrl: item.u, canonicalUrl: item.u })),
      diagnostics: [],
      stats: { pagesFetched: ctx.maxPages, listItemsFound: list.length, detailPagesFetched: wanted.length },
    }
  }
  try {
    await pool.query(
      `INSERT INTO collection_repairs(source_id,column_id,target,failures,attempts,due_at,last_run,last_code)
       SELECT $1,$2,$3,1,0,now()-interval '1 minute',max(id),'timeout' FROM collect_runs`,
      [c.sourceId, c.columnId, page1Target],
    )
    const claim1 = (await claimRepair(pool, new Date()))!
    const r1 = await collect({ maxPages: 2, dryRun: false, scheduled: claim1 }, pool)
    expect(seenMaxPages).toEqual([1])
    expect(r1.repair!.cleared).toBe(1)

    seenMaxPages.length = 0
    await pool.query(
      `INSERT INTO collection_repairs(source_id,column_id,target,failures,attempts,due_at,last_run,last_code)
       SELECT $1,$2,$3,1,0,now()-interval '1 minute',max(id),'timeout' FROM collect_runs`,
      [c.sourceId, c.columnId, page2Target],
    )
    const claim2 = (await claimRepair(pool, new Date()))!
    const r2 = await collect({ maxPages: 2, dryRun: false, scheduled: claim2 }, pool)
    expect(seenMaxPages).toEqual([1, 2])
    expect(r2.repair!.cleared).toBe(1)
    expect(blocksCollection({ ...r2, columns: 1, published: 1, quarantined: 0, fetchFailures: 0, blockedAttachments: 0, storageFailed: false })).toBe(false)
  } finally {
    customCollect = undefined
    await pool.query('DELETE FROM collection_repairs')
  }
}, 30_000)

it('慢源与多栏站点优先调度启动，结果仍保持白名单原始顺序', async () => {
  const slowSet = new Set(['official-hunan', 'official-jiangxi', 'official-sichuan', 'official-xiongan', 'official-shandong'])
  startedOrder.length = 0
  const report = await collect({ maxPages: 1, dryRun: true }, pool)
  const firstSlowIdx = startedOrder.findIndex(id => slowSet.has(id))
  const szIdx = startedOrder.indexOf('official-shenzhen')
  expect(firstSlowIdx).toBeGreaterThanOrEqual(0)
  expect(firstSlowIdx).toBeLessThan(szIdx)
  expect(report.columns.map(key)).toEqual(enabled.map(key))
}, 30_000)
