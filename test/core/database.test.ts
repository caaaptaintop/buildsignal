import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { getAdapter, listAdapters, registerAdapter } from '../../src/adapters/registry.js'
import { Budget } from '../../src/ai/budget.js'
import { collect, parseCollectArgs } from '../../src/cli/collect.js'
import type { CandidateArticle, SourceAdapter } from '../../src/contracts/index.js'
import { assessArticle, upsertArticle } from '../../src/db/articles.js'
import { migrate } from '../../src/db/migrate.js'
import { exportPublicSiteSnapshot } from '../../src/db/snapshot.js'
import { syncWhitelist } from '../../src/db/whitelist.js'
import { resolvePublicationDate } from '../../src/shared/date.js'
import { sources } from '../../src/sources/whitelist.js'

// 独占连接使用 pg_temp。数据库关闭测试连接时回收全部表、视图及序列。
const pool = new pg.Pool({ connectionString: process.env.SNAPSHOT_TEST_DATABASE_URL ?? 'postgres://localhost:5432/construction_watch',
  max: 1, options: '-c search_path=pg_temp' })
const c = sources.find(s => s.sourceId === 'official-shenzhen')!.columns[0]
const options = { source: c.sourceId, column: c.columnId, maxPages: 2, dryRun: false }

function candidate(id: number, date = '2026-09-01'): CandidateArticle {
  return { sourceId: c.sourceId, columnId: c.columnId, title: '关于开展住宅工程质量检查的通知 ' + id,
    publisher: '深圳市住房和建设局', originalUrl: new URL('/test/a?id='+id,c.entryUrl).href,
    ...resolvePublicationDate({ detailDate: date }), publishedAt: date,
    excerptParagraphs: ['开展现场质量检查。'], bodyStatus: 'ok',
    attachments: [{ name: '检查表', url: new URL('/table.xlsx',c.entryUrl).href }], rawMeta: { fixture: true } }
}

let batch: CandidateArticle[] = []
const adapter: SourceAdapter = {
  sourceId: c.sourceId, async collectColumn(column, ctx) {
    expect(ctx.maxPages).toBe(2)
    return { sourceId: column.sourceId, columnId: column.columnId, articles: batch, diagnostics: [],
      stats: { pagesFetched: 1, listItemsFound: batch.length, detailPagesFetched: batch.length } }
  },
}

beforeAll(async () => {
  await migrate(pool)
  await migrate(pool)
  expect((await pool.query("SELECT relpersistence FROM pg_class WHERE oid='articles'::regclass")).rows[0].relpersistence).toBe('t')
  registerAdapter(adapter)
})
afterAll(async () => { await pool.end() })

it('真实 PG 按栏目规则采集、稳定排序分页、隔离错误、相同文章覆盖并恢复', async () => {
  expect(getAdapter(c.sourceId)).toBe(adapter)
  expect(listAdapters()).toContain(adapter)
  const missing = { ...candidate(4), ...resolvePublicationDate({ listDate: '09-03' }) }
  const conflict = { ...candidate(5), ...resolvePublicationDate({ listDate: '2026-09-01', detailDate: '2026-09-03' }) }
  const invalid = { ...candidate(8), dateEvidence: [], publishedAt: '2026-02-30' }
  const unsafe = candidate(10)
  unsafe.attachments.push({ name: '附件', url: 'https://other.invalid/file.pdf' })
  batch = [candidate(1,'2026-08-31'),candidate(2),candidate(3),missing,conflict,
    { ...candidate(6), bodyStatus: 'unknown_template' },{ ...candidate(7), bodyStatus: 'fetch_failed' },invalid,
    { ...candidate(9), dateEvidence: [{ source: 'url_path', raw: '2026-09-01', normalized: '2026-09-01' }] },
    unsafe, { ...candidate(11), originalUrl: 'https://other.invalid/new' },
    { ...candidate(12), bodyStatus: 'media_only', excerptParagraphs: [] }]
  const report = await collect(options, pool)
  expect(report.counts).toEqual({ missing_date: 3, date_conflict: 1, unknown_template: 1, parse_error: 2, attachment_rejected: 1, column_failed: 0 })
  expect(report.columns[0]).toMatchObject({ published: 5, quarantined: 6 })
  const saved = (await pool.query('SELECT report FROM collect_runs WHERE id=$1', [report.runId])).rows[0].report
  expect(saved).toEqual(report)
  expect((await pool.query('SELECT count(*)::int AS n FROM collect_diagnostics WHERE run_id=$1', [report.runId])).rows[0].n).toBe(8)
  const q = (await pool.query("SELECT * FROM articles WHERE quarantine_reason='date_conflict'")).rows[0]
  expect(q.quarantine_evidence[0].evidence.dateConflict).toEqual(conflict.dateConflict)
  expect(q.published_at_evidence).toEqual(conflict.dateEvidence)
  expect(q.raw.meta).toEqual({ fixture:true })
  const before = await exportPublicSiteSnapshot(pool)
  expect(before.sources).toHaveLength(49)
  expect(before.sources.flatMap(s=>s.columns)).toHaveLength(81)
  expect(before.sources.find(s=>s.sourceId==='official-tianjin')?.columns).toHaveLength(3)
  expect(before.articles.map(a=>a.originalUrl)).toEqual([12,10,3,2,1].map(n=>candidate(n).originalUrl))
  expect(before.articles[1].attachments).toEqual(candidate(10).attachments)
  const id = before.articles[3].id
  const firstSeen = (await pool.query('SELECT first_seen_at::text, collected_at::text FROM v_public_articles WHERE id=$1', [id])).rows[0]
  const page = (await pool.query('SELECT id FROM v_public_articles OFFSET 0 LIMIT 2')).rows
  const rest = (await pool.query('SELECT id FROM v_public_articles OFFSET 2')).rows
  expect([...page,...rest].map(a=>a.id)).toEqual(before.articles.map(a=>a.id))

  batch = [{ ...missing, originalUrl: candidate(2).originalUrl+'&utm_source=fixture#top' }]
  await collect({ ...options, dryRun: true }, pool)
  expect((await pool.query('SELECT count(*)::int AS n FROM collect_runs')).rows[0].n).toBe(1)
  expect((await exportPublicSiteSnapshot(pool)).articles).toEqual(before.articles)
  await collect(options, pool)
  expect((await exportPublicSiteSnapshot(pool)).articles.some(a=>a.id === id)).toBe(true)
  batch = [{ ...candidate(2), title: '修订后的原题' }]
  await collect(options, pool)
  const after = await exportPublicSiteSnapshot(pool)
  expect(after.articles.find(a=>a.id === id)).toMatchObject({ title: '修订后的原题', publishedAt: '2026-09-01' })
  expect(after.articles.map(a=>a.id)).toEqual(before.articles.map(a=>a.id))
  expect(after.sources.flatMap(s=>s.columns).reduce((n,c)=>n+c.articleCount,0)).toBe(5)
  const refreshed = (await pool.query('SELECT first_seen_at::text, collected_at::text FROM v_public_articles WHERE id=$1', [id])).rows[0]
  expect(refreshed.first_seen_at).toBe(firstSeen.first_seen_at)
  expect(refreshed.collected_at > firstSeen.collected_at).toBe(true)
})

it('候选栏目拒绝运行，栏目错误可落库且不阻塞下一栏', async () => {
  await expect(collect({ ...options, source: 'official-beijing', column: 'notices' }, pool)).rejects.toThrow('启用栏目')
  let calls = 0
  registerAdapter({ sourceId: 'official-tianjin', async collectColumn(c) {
    if (++calls === 1) throw new Error('官网返回 403 https://example.invalid/path Cookie: 测试标记\n第二行')
    if (c.columnId === 'notices') {
      const malformed: CandidateArticle = { ...candidate(1), sourceId: c.sourceId, columnId: c.columnId,
        originalUrl: new URL('sample.html', c.entryUrl).href,
        get title(): string { throw new Error('缺少标题字段' + '。'.repeat(180)) } }
      return { sourceId: c.sourceId, columnId: c.columnId, articles: [malformed], diagnostics: [],
        stats: { pagesFetched: 1, listItemsFound: 1, detailPagesFetched: 1 } }
    }
    return { sourceId: c.sourceId, columnId: c.columnId, articles: [], diagnostics: [],
      stats: { pagesFetched: 1, listItemsFound: 0, detailPagesFetched: 0 } }
  } })
  const result = await collect({ ...options, source: 'official-tianjin', column: undefined }, pool)
  expect(calls).toBe(3)
  expect(result.counts.column_failed).toBe(1)
  expect(result.counts.parse_error).toBe(1)
  const { rows } = await pool.query('SELECT kind,evidence FROM collect_diagnostics WHERE run_id=$1 ORDER BY id',[result.runId])
  expect(rows).toEqual([
    { kind:'column_failed', evidence:{ pagesFetched:null, error:'官网返回 403 [地址] [已脱敏]' } },
    { kind:'parse_error', evidence:{ error:('缺少标题字段' + '。'.repeat(180)).slice(0,160) } },
  ])
  expect(result.diagnostics.map(d => d.evidence)).toEqual(rows.map(r => r.evidence))
})

it('CLI 参数精确、参数错误先拒绝', () => {
  expect(parseCollectArgs(['--source',c.sourceId,'--column',c.columnId,'--max-pages','2','--dry-run']))
    .toEqual({ ...options, dryRun:true })
  for (const n of ['0','2.2','3x','-2']) expect(()=>parseCollectArgs(['--max-pages='+n])).toThrow()
  expect(()=>parseCollectArgs(['--unknown'])).toThrow()
})

it('入库失败整栏回滚，本次采集的请求与拦截证据仍随运行报告保存', async () => {
  const sourceId = 'official-jiangsu'
  const column = sources.find(s => s.sourceId === sourceId)!.columns[0]
  const blocked = new URL('/example.pdf', column.entryUrl).href
  const transport = vi.fn(async () => new Response('<p>列表</p>', { headers: { 'Content-Type': 'text/html' } }))
  vi.stubGlobal('fetch', transport)
  try {
    await pool.query("ALTER TABLE pg_temp.articles ADD CHECK (source_id <> 'official-jiangsu')")
    registerAdapter({ sourceId, async collectColumn(c, ctx) {
      await ctx.fetchHtml(c.entryUrl)
      await expect(ctx.fetchHtml(blocked)).rejects.toThrow('拦截附件')
      const a: CandidateArticle = { ...candidate(1), sourceId, columnId: c.columnId,
        originalUrl: new URL('/test/1', c.entryUrl).href, attachments: [] }
      return { sourceId, columnId:c.columnId, articles:[a], diagnostics:[],
        stats:{ pagesFetched:1, listItemsFound:1, detailPagesFetched:0 } }
    } })
    const report = await collect({ ...options, source:sourceId, column:column.columnId },pool)
    expect(transport).toHaveBeenCalledOnce()
    expect(report.counts.column_failed).toBe(1)
    expect(report.columns[0].published).toBe(0)
    expect(report.http).toEqual({ blockedBeforeRequest:1, blockedAtHeaders:0, audit:[
      { url:column.entryUrl, contentType:'text/html', status:200, blockedAsAttachment:false },
      { url:blocked, contentType:null, status:null, blockedAsAttachment:true },
    ] })
    expect((await pool.query('SELECT report FROM collect_runs WHERE id=$1',[report.runId])).rows[0].report).toEqual(report)
    expect((await pool.query('SELECT kind FROM collect_diagnostics WHERE run_id=$1',[report.runId])).rows).toEqual([{ kind:'column_failed' }])
  } finally { vi.unstubAllGlobals() }
})

it('0004 迁移幂等、视图露出 body_paragraphs、upsertArticle 完整落库与回退、决策表与账本约束生效', async () => {
  const versions = (await pool.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')).rows
  expect(versions.map(r => r.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

  // 重复直接执行 0004 SQL 保持幂等，并验证空 body_paragraphs 回填为 excerpt_paragraphs
  const migration0004 = await readFile(new URL('../../db/migrations/0004_decisions_and_fulltext.sql', import.meta.url), 'utf8')
  const fullBody = Array.from({ length: 8 }, (_, i) => `完整正文第${i + 1}段`)
  const client = await pool.connect()
  let fullId = 0
  let fallbackId = 0
  try {
    const assessedFull = assessArticle(c, {
      ...candidate(101, '2026-09-10'),
      excerptParagraphs: fullBody.slice(0, 6),
      bodyParagraphs: fullBody,
      bodyBlocks: [{ type: 'heading', level: 2, text: '完整正文' }, { type: 'paragraph', role: 'body', text: fullBody[0] }],
    })
    fullId = await upsertArticle(client, assessedFull.record!)

    const assessedFallback = assessArticle(c, {
      ...candidate(102, '2026-09-10'),
      excerptParagraphs: ['仅有摘要首段'],
      bodyParagraphs: [],
    })
    fallbackId = await upsertArticle(client, assessedFallback.record!)
    expect((await client.query('SELECT body_paragraphs FROM articles WHERE id = $1', [fallbackId])).rows[0].body_paragraphs)
      .toEqual(['仅有摘要首段'])

    await client.query("UPDATE articles SET body_paragraphs = '[]'::jsonb WHERE id = $1", [fallbackId])
    await client.query(migration0004)
    await client.query(migration0004)
  } finally {
    client.release()
  }

  const viewRows = (await pool.query<{ id: number; excerpt_paragraphs: string[]; body_paragraphs: string[] }>(
    'SELECT id, excerpt_paragraphs, body_paragraphs FROM v_public_articles WHERE id = ANY($1::int[]) ORDER BY id',
    [[fullId, fallbackId]],
  )).rows
  expect(viewRows).toEqual([
    { id: fullId, excerpt_paragraphs: fullBody.slice(0, 6), body_paragraphs: fullBody },
    { id: fallbackId, excerpt_paragraphs: ['仅有摘要首段'], body_paragraphs: ['仅有摘要首段'] },
  ])

  const snap = await exportPublicSiteSnapshot(pool)
  expect(snap.articles.find(a => a.id === fullId)?.bodyParagraphs).toEqual(fullBody)
  expect(snap.articles.find(a => a.id === fullId)?.bodyBlocks).toEqual([
    { type: 'heading', level: 2, text: '完整正文' }, { type: 'paragraph', role: 'body', text: fullBody[0] },
  ])
  expect(snap.articles.find(a => a.id === fallbackId)?.bodyParagraphs).toEqual(['仅有摘要首段'])
  expect(snap.articles.find(a => a.id === fallbackId)?.bodyBlocks).toBeUndefined()

  // 使用同一 client，避免预期的 SQL 错误销毁 pg_temp 会话。
  const checkClient = await pool.connect()
  try {
    const updatedBody = [...fullBody, '官网追加的正文']
    const updated = assessArticle(c, { ...candidate(101, '2026-09-10'),
      excerptParagraphs: fullBody.slice(0, 6), bodyParagraphs: updatedBody }).record!
    expect(await upsertArticle(checkClient, updated)).toBe(fullId)
    expect((await checkClient.query('SELECT body_paragraphs FROM articles WHERE id = $1', [fullId])).rows[0].body_paragraphs)
      .toEqual(updatedBody)

    const guarded = await upsertArticle(checkClient, assessArticle(c, candidate(103)).record!)
    const degraded = assessArticle(c, { ...candidate(103), title: '异常响应标题', bodyStatus: 'unknown_template',
      excerptParagraphs: [], bodyParagraphs: [] }).record!
    expect(await upsertArticle(checkClient, degraded)).toBe(guarded)
    expect((await checkClient.query('SELECT title,body_status,publication_status,column_id FROM articles WHERE id = $1', [guarded])).rows[0])
      .toEqual({ title: candidate(103).title, body_status: 'ok', publication_status: 'published', column_id: c.columnId })

    const movedId = await upsertArticle(checkClient, assessArticle(c, candidate(104)).record!)
    const repeated = { ...assessArticle(c, candidate(104)).record!, article: { ...candidate(104), columnId: 'wrong-column' } } as never
    await upsertArticle(checkClient, repeated)
    expect((await checkClient.query('SELECT column_id FROM articles WHERE id = $1', [movedId])).rows[0].column_id).toBe(c.columnId)

    await checkClient.query(`INSERT INTO article_ai_decisions
      (article_id, content_hash, doc_type, doc_stage, core_tracks, domain_tags, importance_score, tier, tier_reason, provider, model, prompt_version)
      VALUES ($1, 'h1', '政策法规', '征求意见', '["智能建造"]'::jsonb, '["智能建造","质量安全"]'::jsonb, 88, 'L2', '核心赛道征求意见', 'gemini', 'gemini-decision-1', 'p1')`,
      [fullId])
    await expect(checkClient.query(`INSERT INTO article_ai_decisions
      (article_id, content_hash, doc_type, doc_stage, importance_score, tier, tier_reason, provider, model, prompt_version)
      VALUES ($1, 'h2', '未知类型', '常规发布', 50, 'L1', 'x', 'gemini', 'm', 'p1')`, [fallbackId])).rejects.toMatchObject({ code: '23514' })
    await expect(checkClient.query(`INSERT INTO article_ai_decisions
      (article_id, content_hash, doc_type, doc_stage, importance_score, tier, tier_reason, provider, model, prompt_version)
      VALUES ($1, 'h2', '行业动态', '未知阶段', 50, 'L1', 'x', 'gemini', 'm', 'p1')`, [fallbackId])).rejects.toMatchObject({ code: '23514' })
    await expect(checkClient.query(`INSERT INTO article_ai_decisions
      (article_id, content_hash, doc_type, doc_stage, importance_score, tier, tier_reason, provider, model, prompt_version)
      VALUES ($1, 'h2', '行业动态', '常规发布', 101, 'L1', 'x', 'gemini', 'm', 'p1')`, [fallbackId])).rejects.toMatchObject({ code: '23514' })
    await expect(checkClient.query(`INSERT INTO article_ai_decisions
      (article_id, content_hash, doc_type, doc_stage, importance_score, tier, tier_reason, provider, model, prompt_version)
      VALUES ($1, 'h2', '行业动态', '常规发布', 50, 'L3', 'x', 'gemini', 'm', 'p1')`, [fallbackId])).rejects.toMatchObject({ code: '23514' })

    await checkClient.query('DELETE FROM articles WHERE id = $1', [fullId])
    expect((await checkClient.query('SELECT 1 FROM article_ai_decisions WHERE article_id = $1', [fullId])).rowCount).toBe(0)
  } finally {
    checkClient.release()
  }

  // 验证 llm_usage_ledger 支持 decide_article 及拒绝非法 task_kind
  const budget = new Budget(10, pool)
  const ledgerId = await budget.reserve('decide_article', 'openai', 'gpt-6-luna')
  await budget.finish(ledgerId, { prompt: 120, completion: 30 }, 45, null)
  const ledgerClient = await pool.connect()
  try {
    const ledgerRow = (await ledgerClient.query('SELECT task_kind, provider, model, status FROM llm_usage_ledger WHERE id = $1', [ledgerId])).rows[0]
    expect(ledgerRow).toEqual({ task_kind: 'decide_article', provider: 'openai', model: 'gpt-6-luna', status: 'ok' })
    await expect(ledgerClient.query(`INSERT INTO llm_usage_ledger (usage_date, task_kind, provider, model, status)
      VALUES (CURRENT_DATE, 'invalid_task', 'gemini', 'm', 'ok')`)).rejects.toMatchObject({ code: '23514' })
  } finally {
    ledgerClient.release()
  }
})

it('syncWhitelist 校验 allowedExactPostUrls 与 listEndpoint 防篡改', async () => {
  const hunanCol = sources.find(s => s.sourceId === 'official-hunan')!.columns.find(c => c.columnId === 'notices')!
  const jilinCol = sources.find(s => s.sourceId === 'official-jilin')!.columns.find(c => c.columnId === 'disclosure')!
  const origPost = hunanCol.allowedExactPostUrls
  const origList = jilinCol.listEndpoint
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    hunanCol.allowedExactPostUrls = ['https://evil.example/post']
    await expect(syncWhitelist(client)).rejects.toThrow('栏目白名单不完整或变更未经核准')
    hunanCol.allowedExactPostUrls = origPost

    jilinCol.listEndpoint = 'https://evil.example/list.jsp'
    await expect(syncWhitelist(client)).rejects.toThrow('栏目白名单不完整或变更未经核准')
    await client.query('ROLLBACK')
  } finally {
    hunanCol.allowedExactPostUrls = origPost
    jilinCol.listEndpoint = origList
    client.release()
  }
})
