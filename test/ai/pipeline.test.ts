import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { Budget } from '../../src/ai/budget.js'
import { AiClient } from '../../src/ai/client.js'
import { clusterEvents } from '../../src/ai/cluster.js'
import { dailyBrief } from '../../src/ai/daily-brief.js'
import { enrichArticle, pendingArticles } from '../../src/ai/enrich.js'
import { beijingDay } from '../../src/ai/types.js'
import { pendingDecisions } from '../../src/ai/decision.js'
import { runAiPipeline } from '../../src/ai/pipeline.js'
import { AiRunState } from '../../src/ai/run-state.js'
import { main } from '../../src/cli/enrich.js'
import { migrate } from '../../src/db/migrate.js'
import { day, decisionReply, minimalPdf, writing, writingReply } from './fixtures.js'

const exec = promisify(execFile)
const brewPg = '/opt/homebrew/opt/postgresql@16/bin'
const bin = process.env.PG_BIN_DIR ?? (existsSync(join(brewPg, 'initdb')) ? brewPg : '')
let pool: pg.Pool, root: string, started = false
let pgEnv: NodeJS.ProcessEnv
const env = { SCHEDULER_STATE_PATH: '', MODEL_CALLS_ENABLED: 'true', GOOGLE_API_KEY: 'fixture-gemini', OPENAI_API_KEY: 'fixture-openai' }
const bodyOnlyFact = '网页全文列出试点范围。'
const attachmentOnlyFact = '建标〔2026〕8号第三条自2026年12月22日起施行。'
const common = { briefDate: day }
const base = { sourceId: 'official-mohurd', column: 'policy', publishedAt: day, firstSeen: '2026-12-10T00:00:00Z',
  body: [bodyOnlyFact], attachments: [] as { name: string; url: string }[] }
type Fixture = Partial<typeof base> & { title: string }

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'cw-ai-db-'))
  await mkdir(join(root, 'socket'))
  pgEnv = { ...process.env }
  for (const key of Object.keys(pgEnv)) if (key.startsWith('PG')) delete pgEnv[key]
  const args = { env: pgEnv, timeout: 20_000 }
  await exec(join(bin, 'initdb'), ['-D', join(root, 'data'), '-U', 'fixture', '-A', 'trust', '--no-locale', '--encoding=UTF8'], args)
  await exec(join(bin, 'pg_ctl'), ['-D', join(root, 'data'), '-l', join(root, 'postgres.log'), '-w', 'start',
    '-o', '-k ' + join(root, 'socket') + " -c listen_addresses=''"], args)
  started = true
  pool = new pg.Pool({ host: join(root, 'socket'), database: 'postgres', user: 'fixture', max: 4, port: 5432 })
  await migrate(pool)
}, 40_000)

beforeEach(async () => {
  env.SCHEDULER_STATE_PATH = join(await mkdtemp(join(root, 'ai-state-')), 'state.json')
  await pool.query('TRUNCATE articles,event_clusters,daily_briefs,llm_usage_ledger RESTART IDENTITY CASCADE')
})

afterAll(async () => {
  if (!root) return
  try {
    await pool?.end()
    if (started) await exec(join(bin, 'pg_ctl'), ['-D', join(root, 'data'), '-w', 'stop', '-m', 'fast'], { env: pgEnv, timeout: 20_000 })
  } finally { await rm(root, { recursive: true, force: true }) }
}, 30_000)

async function seed(fixtures: Fixture[]) {
  const ids: number[] = []
  for (const fixture of fixtures) {
    const a = { ...base, ...fixture }
    const r = await pool.query<{ id: number }>(`INSERT INTO articles
      (source_id,column_id,title,publisher,original_url,canonical_url,published_at,first_seen_at,published_at_evidence,
       excerpt_paragraphs,body_paragraphs,body_status,raw,publication_status)
      VALUES($1,$2,$3,'测试发文机关',$4,$4,$5,$6,'[]','["节选"]',$7,'ok',$8,'published') RETURNING id`,
    [a.sourceId, a.column, a.title, 'https://example.test/' + a.title, a.publishedAt, a.firstSeen, JSON.stringify(a.body),
      JSON.stringify({ attachments: a.attachments })])
    ids.push(r.rows[0].id)
  }
  return ids
}

function mockPipeline() {
  const steps: string[] = []
  const inputs: { step: string; input: unknown }[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    if (String(url).endsWith('/policy.txt')) {
      steps.push('attachment')
      return new Response(attachmentOnlyFact + '\n请联系 fixture@example.test，电话13800001234。')
    }
    const body = JSON.parse(String(options?.body))
    if (String(url).endsWith('/decisions')) {
      steps.push('decide')
      const input = JSON.parse(body.input.split('\n').at(-1))
      inputs.push({ step: 'decide', input })
      return decisionReply(body.questions, input.title.startsWith('流水') ? {
        core: false, noise: 0.8, score: 1, docType: '监管与许可',
      } : input.title.startsWith('常规') ? { core: false, score: 1, docType: '行业动态' } : {})
    }
    const gemini = !!body.contents
    const input = JSON.parse(gemini ? body.contents[0].parts[0].text : body.messages[1].content)
    if (Array.isArray(input)) {
      steps.push('cluster')
      inputs.push({ step: 'cluster', input })
      return writingReply({ groups: [{ title: '智能建造试点', summary: '组织试点', articleIds: input.map(a => a.id),
        tags: ['智能建造', '标准规范', '非法标签'] }] }, gemini)
    }
    if (input.day) {
      steps.push('brief')
      inputs.push({ step: 'brief', input })
      return writingReply({ headline: '住建试点日报', overview: '试点进展',
        topPicks: [{ title: '试点动态', summary: '各地试点文件', articleIds: [input.articles[0].id],
          clusterIds: input.clusters.map((c: { id: number }) => c.id) }], sections: [] }, gemini)
    }
    steps.push('enrich')
    inputs.push({ step: 'enrich', input })
    return writingReply({ ...writing, summary: input.attachmentText ? attachmentOnlyFact : writing.summary,
      tags: ['模型旧标签'], importanceScore: 0 }, gemini)
  })
  return { steps, inputs, fetch, services: { env, pool, fetch } }
}

it('改写标题后仍就地扩组，复用未引用历史组并清理冗余，保留日报引用组', async () => {
  const [a,b,c,d,e,f,g] = await seed(Array.from({ length: 7 }, (_, i) => ({
    title: '试点项目' + i, ...(i % 2 ? { sourceId: 'official-suzhou' as const, column: 'notices' } : {}),
  })))
  const { services } = mockPipeline()
  await runAiPipeline({ ...common, skipBrief: true, skipCluster: true }, services)
  const run = (title: string, articleIds: number[], model = 'model-v2') => clusterEvents(pool,
    new AiClient(new Budget(1), { ...env, GEMINI_MODEL: model }, async () =>
      writingReply({ groups: [{ title, summary: title, articleIds }] }, true)), day)
  const stored = async () => (await pool.query(`SELECT c.id,c.title,c.model,c.cluster_key,c.article_count,c.source_count,
    array_agg(m.article_id ORDER BY m.article_id) AS members FROM event_clusters c
    JOIN event_cluster_articles m ON c.id=m.cluster_id GROUP BY c.id ORDER BY c.id`)).rows
  await run('目标项目申报和验收',[a,b,c],'model-v1')
  await pool.query("UPDATE event_clusters SET cluster_key='legacy-group-key' WHERE id=1")
  await run('申报验收',[a,b])
  expect(await stored()).toMatchObject([{ id: 1, title: '目标项目申报和验收', cluster_key: 'legacy-group-key', members: [a,b,c] }])
  await run('工程办理进度',[b,c,d])
  const [expanded] = await stored()
  expect(expanded).toMatchObject({ id: 1, title: '工程办理进度', model: 'model-v2', article_count: 4, source_count: 2, members: [a,b,c,d] })
  expect(expanded.cluster_key).toMatch(/^m3:/)
  await run('独立试点',[a,f,g])
  const separate = (await stored())[1]
  async function legacy(key: string, ids: number[]) {
    const { rows: [group] } = await pool.query(`INSERT INTO event_clusters
      (cluster_key,title,summary,importance_score,source_count,article_count,latest_published_at,provider,model)
      VALUES($1,'历史归组','摘要',50,2,3,$2,'fixture','fixture') RETURNING id`, [key, day])
    await pool.query(`INSERT INTO event_cluster_articles
      SELECT $1,member,'原文' FROM unnest($2::int[]) AS member`, [group.id, ids])
    return group.id
  }
  await legacy('legacy-a', [a,b,c])
  const reusable = await legacy('legacy-b', [b,c,d])
  await pool.query(`INSERT INTO daily_briefs(brief_date,headline,overview,top_picks,sections,source_article_ids,provider,model)
    VALUES ($1,'日报','摘要','[{"clusterIds":[1]}]','[]',$2::jsonb,'fixture','fixture')`, [day, JSON.stringify([a,b,c,d])])
  await run('申报验收',[a,b,d,e])
  await run('申报验收',[a,b,c,d,e])
  expect((await stored()).map(group => [group.id, group.members])).toEqual([
    [1,[a,b,c,d]],[separate.id,[a,f,g]],[reusable,[a,b,c,d,e]],
  ])
  expect((await pool.query('SELECT top_picks FROM daily_briefs')).rows[0].top_picks).toEqual([{ clusterIds: [1] }])
})

it('日报先过滤已被取代的历史组，即使完整组有文章超出本期窗口', async () => {
  const [a,b,c] = await seed([{ title: '省厅试点' }, { title: '转发试点', sourceId: 'official-suzhou', column: 'notices' },
    { title: '早期试点介绍', publishedAt: '2026-12-01' }])
  const { services } = mockPipeline()
  await runAiPipeline({ ...common, skipCluster: true, skipBrief: true }, services)
  const client = (title: string, ids: number[]) => new AiClient(new Budget(1), env, async () =>
    writingReply({ groups: [{ title, summary: title, articleIds: ids }] }, true))
  await clusterEvents(pool, client('试点项目启动',[a,b]), day)
  await pool.query(`INSERT INTO daily_briefs(brief_date,headline,overview,top_picks,sections,source_article_ids,provider,model)
    VALUES ('2026-12-09','日报','摘要','[{"clusterIds":[1]}]','[]',$1::jsonb,'fixture','fixture')`, [JSON.stringify([a,b])])
  await clusterEvents(pool, client('试点项目申报',[a,b,c]), day)
  const { fetch, inputs } = mockPipeline()
  await expect(dailyBrief(pool, new AiClient(new Budget(1), env, fetch), day)).resolves.toMatchObject({ skipped: true, reason: 'local_build' })
  expect(inputs).toEqual([])
})

it('无标题关键词的短壳仅为 L1 提取附件并复判，文本只下载一次并脱敏', async ({ onTestFinished }) => {
  const scratch = await mkdtemp(join(root, 'shell-test-'))
  vi.stubEnv('TMPDIR', scratch)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const fixture = (title: string) => ({
    title, body: [title, '', '测试发文机关', '2026年12月10日'],
    attachments: [{ name: title + '.txt', url: 'https://www.mohurd.gov.cn/files/' + encodeURIComponent(title) + '.txt' }],
  })
  const [shell, l0, l2, failed, empty, corrected] = await seed([
    fixture('工作事项'), fixture('例行许可'), fixture('示范项目'), fixture('下载失败'), fixture('空内容'), fixture('分类补充'),
  ])
  const attachmentRequests: string[] = [], reviews: string[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    if (new URL(String(url)).hostname === 'www.mohurd.gov.cn') {
      const title = decodeURIComponent(String(url).split('/').at(-1)!).replace(/\.txt$/, '')
      attachmentRequests.push(title)
      if (title === '下载失败') return new Response(null, { status: 404 })
      if (title === '空内容') return new Response('  ')
      return new Response(attachmentOnlyFact + '\n邮箱 fixture@example.test，电话 13800001234。')
    }
    const body = JSON.parse(String(options?.body))
    if (String(url).endsWith('/decisions')) {
      const input = JSON.parse(body.input.split('\n').at(-1))
      if (input.attachmentExcerpt) {
        reviews.push(input.title)
        expect(input.attachmentExcerpt).toContain(attachmentOnlyFact)
        expect(input.attachmentExcerpt).not.toMatch(/fixture@example[.]test|13800001234/)
        return decisionReply(body.questions, input.title === '分类补充'
          ? { docType: '监管与许可', docStage: '官方解读', core: false, score: 1 } : { score: 3 })
      }
      return decisionReply(body.questions, input.title === '例行许可'
        ? { docType: '监管与许可', core: false, score: 1, noise: 0.92 }
        : input.title === '示范项目' ? { score: 3 } : { docType: '行业动态', core: false, score: 1 })
    }
    const input = JSON.parse(body.contents[0].parts[0].text)
    expect(input.attachmentText).toContain(attachmentOnlyFact)
    return writingReply({ ...writing, summary: attachmentOnlyFact })
  })
  const isolated = { ...common, skipBrief: true, skipCluster: true }
  expect(await runAiPipeline(isolated, { env, pool, fetch })).toMatchObject({ decided: 6, enriched: 2, calls: 10, errors: {} })
  expect(attachmentRequests.sort()).toEqual(['下载失败','分类补充','工作事项','示范项目','空内容'].sort())
  expect(reviews.sort()).toEqual(['工作事项','分类补充'].sort())
  expect(await readdir(scratch)).toEqual([])
  const { rows } = await pool.query(`SELECT article_id,tier,doc_type,doc_stage,prompt_version,
    (domain_tag_probs->'_attachment_reviews' ? content_hash) AS reviewed
    FROM article_ai_decisions ORDER BY article_id`)
  expect(rows.map(row => [row.article_id, row.tier, row.reviewed])).toEqual([
    [shell,'L2',true],[l0,'L0',false],[l2,'L2',false],[failed,'L1',true],[empty,'L1',true],[corrected,'L1',true],
  ])
  expect(rows.at(-1)).toMatchObject({ doc_type: '监管与许可', doc_stage: '官方解读', prompt_version: 'm4-decision-3' })
  expect(await runAiPipeline(isolated, { env, pool, fetch })).toMatchObject({ decided: 0, enriched: 0, calls: 0 })
  await pool.query("UPDATE article_ai_decisions SET prompt_version='m4-decision-1' WHERE article_id=$1",[shell])
  expect(await runAiPipeline({ ...isolated, decisionsOnly: true }, { env, pool, fetch }))
    .toMatchObject({ decided: 1, calls: 1, errors: {} })
  expect((await pool.query('SELECT tier FROM article_ai_decisions WHERE article_id=$1',[shell])).rows[0].tier).toBe('L2')
  expect(reviews).toHaveLength(2)
})

it('同版 L2 精读可补入恢复的附件，后续附件读取失败保留带附件的结果', async () => {
  await seed([{ title: '智能建造试点方案',
    attachments: [{ name: '方案.txt', url: 'https://www.mohurd.gov.cn/files/policy.txt' }] }])
  const { fetch, services } = mockPipeline()
  expect(await runAiPipeline({ ...common, decisionsOnly: true }, services)).toMatchObject({ decided: 1 })
  const [candidate] = await pendingArticles(pool, 1)
  const client = new AiClient(new Budget(3), env, fetch)
  const unavailable = async () => new Response(null, { status: 503 })
  expect(await enrichArticle(client, candidate, pool, fetch)).toBeTruthy()
  await expect(enrichArticle(client, candidate, pool, unavailable)).rejects.toThrow('attachment_transient')
  expect((await pool.query('SELECT attachment_used,summary FROM article_ai_enrichments')).rows)
    .toEqual([{ attachment_used: true, summary: attachmentOnlyFact }])
})

it('真实迁移的临时库串行跑通判断、L2 附件与全文精读、跨源归组和日报，重复执行幂等', async () => {
  const [central, city, l0, l1] = await seed([
    { title: '智能建造试点方案', attachments: [{ name: '方案.txt', url: 'https://www.mohurd.gov.cn/files/policy.txt' }] },
    { sourceId: 'official-suzhou', column: 'notices', title: '智能建造试点落实' },
    { title: '流水资质核准', attachments: [{ name: '不下载.txt', url: 'https://www.mohurd.gov.cn/files/never.txt' }] },
    { sourceId: 'official-suzhou', column: 'notices', title: '常规行业交流', body: [bodyOnlyFact.repeat(10)],
      attachments: [{ name: '不下载.pdf', url: 'https://zfcjj.suzhou.gov.cn/files/never.pdf' }] },
  ])
  // M3 留下的精读记录不应使 L0/L1 进入新候选池。
  await pool.query(`INSERT INTO article_ai_enrichments(article_id,content_hash,summary,key_points,tags,
    importance_score,importance_reason,provider,model,prompt_version)
    SELECT id,'legacy','旧摘要','[]','["政策法规"]',98,'旧评分','deepseek','legacy','m3-1'
    FROM articles WHERE id=ANY($1::int[])`, [[l0,l1]])

  const { steps, inputs, services } = mockPipeline()
  expect(await runAiPipeline(common, services)).toMatchObject({ decided: 4, enriched: 2, calls: 7,
    cluster: { groups: 1, skipped: false }, brief: { skipped: true, reason: 'local_build' }, errors: {} })
  expect(steps).toEqual(['decide', 'decide', 'decide', 'decide', 'attachment', 'enrich', 'enrich', 'cluster'])
  const decisions = await pool.query('SELECT article_id,tier,domain_tags,prompt_version FROM article_ai_decisions ORDER BY article_id')
  expect(decisions.rows).toEqual([
    { article_id: central, tier: 'L2', domain_tags: ['智能建造'], prompt_version: 'm4-decision-3' },
    { article_id: city, tier: 'L2', domain_tags: ['智能建造'], prompt_version: 'm4-decision-3' },
    { article_id: l0, tier: 'L0', domain_tags: [], prompt_version: 'm4-decision-3' },
    { article_id: l1, tier: 'L1', domain_tags: [], prompt_version: 'm4-decision-3' },
  ])
  const enrichmentInputs = inputs.filter(i => i.step === 'enrich').map(i => i.input)
  expect(JSON.stringify(enrichmentInputs)).not.toMatch(/fixture@example[.]test|13800001234/)
  expect(enrichmentInputs).toContainEqual(expect.objectContaining({
    title: '智能建造试点方案', bodyParagraphs: [bodyOnlyFact], docType: '项目与试点', docStage: '征求意见',
    domainTags: ['智能建造'], attachmentText: expect.stringContaining(attachmentOnlyFact),
  }))
  expect((await pool.query(`SELECT article_id,tags,summary,importance_score,attachment_used,attachment_notes,prompt_version
    FROM article_ai_enrichments WHERE prompt_version='m4-2' ORDER BY article_id`)).rows).toEqual([
    { article_id: central, tags: ['智能建造'], summary: attachmentOnlyFact, importance_score: 72,
      attachment_used: true, attachment_notes: null, prompt_version: 'm4-2' },
    { article_id: city, tags: ['智能建造'], summary: writing.summary, importance_score: 72,
      attachment_used: false, attachment_notes: null, prompt_version: 'm4-2' },
  ])
  expect((await pool.query(`SELECT c.tags,array_agg(m.article_id ORDER BY m.article_id) AS ids
    FROM event_clusters c JOIN event_cluster_articles m ON m.cluster_id=c.id GROUP BY c.id`)).rows)
    .toEqual([{ tags: ['智能建造'], ids: [central,city] }])
  expect((await pool.query('SELECT source_article_ids FROM daily_briefs')).rows).toEqual([])
  expect((await pool.query('SELECT domain_tag_probs FROM article_ai_decisions WHERE article_id=$1', [central]))
    .rows[0].domain_tag_probs).toMatchObject({ 智能建造: 0.84, _confidence: { 智能建造: 0.84, 绿色建筑: 0.92 } })
  expect((await pool.query('SELECT task_kind,prompt_tokens,completion_tokens,status FROM llm_usage_ledger ORDER BY id')).rows)
    .toEqual([
      ...Array.from({ length: 4 }, () => ({ task_kind: 'decide_article', prompt_tokens: 11, completion_tokens: 0, status: 'ok' })),
      ...['enrich_article','enrich_article','cluster_events'].map(task_kind =>
        ({ task_kind, prompt_tokens: 13, completion_tokens: 7, status: 'ok' })),
    ])
  expect(await runAiPipeline({ ...common, skipCluster: true }, services)).toMatchObject({ decided: 0, enriched: 0, calls: 0,
    brief: { reason: 'local_build' }, errors: {} })
  await pool.query("UPDATE source_columns SET name='测试换栏目名' WHERE source_id='official-mohurd' AND column_id='policy'")
  expect(await runAiPipeline({ ...common, skipCluster: true }, services)).toMatchObject({ decided: 0, enriched: 0, calls: 0 })
  await pool.query("UPDATE articles SET body_paragraphs='[\"仅正文有更新\"]' WHERE id=$1", [central])
  expect(await runAiPipeline({ ...common, maxDecisions: 0, skipCluster: true }, services)).toMatchObject({
    decided: 0, enriched: 0, decisionLimitReached: true, brief: { reason: 'local_build' },
  })
  expect(await runAiPipeline({ ...common, skipBrief: true, skipCluster: true }, services))
    .toMatchObject({ decided: 1, enriched: 1, calls: 2, errors: {} })
})

it('只判断时遵守上限，后续 L2 精读可处理上次剩余，prompt 版本变化重算', async () => {
  const [id] = await seed([{ title: '试点一' }, { title: '试点二' }])
  const { services } = mockPipeline()
  const only = { ...common, maxDecisions: 2, decisionsOnly: true }
  const capped = { ...services, env: { ...services.env, LLM_RUN_MAX_DECISIONS: '1' } }
  expect(await runAiPipeline(only, capped)).toMatchObject({
    decided: 1, decisionLimitReached: true, enriched: 0, calls: 1, cluster: { skipped: true }, brief: { reason: 'not_requested' },
  })
  expect(await runAiPipeline(only, capped)).toMatchObject({ decided: 1, decisionLimitReached: false, calls: 1 })
  expect(await runAiPipeline({ ...common, maxArticles: 1, skipBrief: true }, services))
    .toMatchObject({ decided: 0, enriched: 1, articleLimitReached: true })
  await pool.query("UPDATE article_ai_decisions SET prompt_version='old' WHERE article_id=$1", [id])
  expect(await runAiPipeline({ ...common, skipBrief: true }, services)).toMatchObject({
    decided: 1, enriched: 1, articleLimitReached: false, errors: {},
  })
})

it('只用 OpenAI 时扫描件不直传且保留分类，跳过精读避免无依据改写', async () => {
  await seed([{ title: '智能建造技术方案', attachments: [{ name: '扫描.pdf', url: 'https://www.mohurd.gov.cn/files/scan.pdf' }] }])
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    if (String(url).endsWith('/scan.pdf')) return new Response(minimalPdf(false))
    const body = JSON.parse(String(options?.body))
    if (String(url).endsWith('/decisions')) return decisionReply(body.questions)
    throw new Error('不应发起精读写作请求')
  })
  expect(await runAiPipeline({ ...common, skipBrief: true, skipCluster: true }, { env: { ...env, GOOGLE_API_KEY: '' }, pool, fetch }))
    .toMatchObject({ decided: 1, enriched: 0, calls: 1, errors: {}, models: { 'openai/gpt-6-luna': 1 } })
  expect((await pool.query('SELECT count(*)::int AS n FROM article_ai_enrichments')).rows).toEqual([{ n: 0 }])
})

it('AI 管线不再生成旧式日报（日报改由静态构建 local_build 生成）', async () => {
  await seed([
    { title: '今日试点' },
    { title: '边界补入', sourceId: 'official-suzhou', column: 'notices',
      publishedAt: '2026-12-07', firstSeen: '2026-12-09T16:00:00Z' },
    { title: '昨天已发现', publishedAt: '2026-12-09', firstSeen: '2026-12-09T15:59:59Z' },
    { title: '早于补入窗口', publishedAt: '2026-12-06', firstSeen: '2026-12-10T00:00:00Z' },
    { title: '常规今日动态' },
    { title: '停用栏目', sourceId: 'official-beijing', column: 'notices' },
  ])
  const { inputs, services } = mockPipeline()
  expect(await runAiPipeline({ ...common, skipCluster: true }, services)).toMatchObject({
    decided: 5, enriched: 4, errors: {}, brief: { skipped: true, reason: 'local_build' },
  })
  expect(inputs.find(i => i.step === 'brief')).toBeUndefined()
  expect(await runAiPipeline({ ...common, skipCluster: true, briefDate: '2026-12-13' }, services))
    .toMatchObject({ brief: { skipped: true, reason: 'local_build' }, calls: 0, errors: {} })
})

it('token 预算从北京当日账本合计，达到阈值后阻拦后续阶段和下次运行', async () => {
  await seed([{ title: '试点一' }, { title: '试点二' }])
  await pool.query(`INSERT INTO llm_usage_ledger(usage_date,task_kind,provider,model,prompt_tokens,completion_tokens,status)
    VALUES ($1::date - 1,'enrich_article','gemini','fixture',99999,99999,'ok'),
           ($1::date,'enrich_article','gemini','fixture',4,3,'error')`, [beijingDay()])
  const { fetch } = mockPipeline(), services = { pool, fetch, env: { ...env, LLM_DAILY_MAX_TOKENS: '18' } }
  expect(await runAiPipeline(common, services)).toMatchObject({ decided: 1, enriched: 0, calls: 1, dailyLimitReached: true, errors: {} })
  expect(await runAiPipeline(common, services)).toMatchObject({ decided: 0, enriched: 0, calls: 0, dailyLimitReached: true, errors: {} })
  expect(fetch).toHaveBeenCalledOnce()
})

it('共享调用预算的并发预占不能超额', async () => {
  const a = new Budget(4, pool), b = new Budget(4, pool)
  const rows = await Promise.allSettled([a, b, a, b, a, b].map(budget => budget.reserve('decide_article', 'gemini', 'fixture')))
  expect(rows.filter(r => r.status === 'fulfilled')).toHaveLength(4)
  expect((await pool.query('SELECT id FROM llm_usage_ledger')).rowCount).toBe(4)
})

it('dry-run 用样本走判断与 L2 精读，不读写 DB，CLI 支持仅判断和上限', async () => {
  const { steps, fetch, services } = mockPipeline()
  expect(await runAiPipeline({ ...common, dryRun: true }, services))
    .toMatchObject({ dryRun: true, decided: 2, enriched: 2, calls: 4, errors: {} })
  expect(steps).toEqual(['decide','decide','enrich','enrich'])
  expect((await pool.query('SELECT id FROM llm_usage_ledger')).rowCount).toBe(0)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    vi.stubGlobal('fetch', fetch)
    vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
    vi.stubEnv('GOOGLE_API_KEY', 'fixture-gemini')
    vi.stubEnv('DECISION_PRIMARY', 'gemini')
    vi.stubEnv('LLM_DAILY_MAX_CALLS', '10')
    vi.stubEnv('LLM_DAILY_MAX_TOKENS', '10000')
    await main(['--dry-run', '--decisions-only', '--max-decisions', '1'])
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
      decided: 1, enriched: 0, calls: 1, dryRun: true, decisionLimitReached: true,
    })
  } finally { log.mockRestore(); vi.unstubAllGlobals(); vi.unstubAllEnvs() }
})

it('归组跳过空转与同一指纹，新增精读或手动强制时重新执行', async () => {
  await seed([{ title: '省厅试点' }, { title: '地方试点', sourceId: 'official-suzhou', column: 'notices' }])
  const { fetch, services } = mockPipeline()
  const opts = { ...common, skipBrief: true }
  await expect(runAiPipeline(opts, services)).resolves.toMatchObject({ calls: 5, cluster: { groups: 1 } })
  await expect(runAiPipeline(opts, services)).resolves.toMatchObject({ calls: 0, cluster: { reason: 'unchanged' } })
  const state = new AiRunState(env)
  try {
    const budget = new Budget(1)
    await expect(clusterEvents(pool, new AiClient(budget, env, fetch), day, { state, enriched: 1 }))
      .resolves.toMatchObject({ skipped: true, reason: 'unchanged' })
    expect(budget.calls).toBe(0)
  } finally { state.close() }
  await seed([{ title: '补充试点' }])
  await expect(runAiPipeline(opts, services)).resolves.toMatchObject({ calls: 3, enriched: 1, cluster: { groups: 1 } })
  await expect(runAiPipeline({ ...opts, forceCluster: true }, services)).resolves.toMatchObject({ calls: 1, cluster: { groups: 1 } })
})

it('相邻运行跳过失败文章，同一指纹最多两次，新正文可以再次精读', async ({ onTestFinished }) => {
  const [id] = await seed([{ title: '有待核验的试点' }])
  const base = mockPipeline()
  let reject = true
  const fetch = vi.fn<typeof globalThis.fetch>((url, options) => String(url).endsWith('/decisions')
    ? base.fetch(url, options)
    : Promise.resolve(writingReply(reject ? { ...writing, summary: '按建标〔2026〕999号执行。' } : writing)))
  const options = { ...common, skipBrief: true, skipCluster: true }
  const services = { ...base.services, fetch }
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  onTestFinished(() => clock.mockRestore())
  await expect(runAiPipeline(options, services)).resolves.toMatchObject({
    calls: 3, errors: { 'enrich/ungrounded': 1 }, errorDetails: { 'enrich/ungrounded:doc_no:建标〔2026〕999号': 1 },
  })
  await expect(runAiPipeline(options, services)).resolves.toMatchObject({ calls: 0, errors: {} })
  clock.mockReturnValue(now + 25 * 60 * 60_000)
  await expect(runAiPipeline(options, services)).resolves.toMatchObject({ calls: 2, errors: { 'enrich/ungrounded': 1 } })
  clock.mockReturnValue(now + 72 * 60 * 60_000)
  await expect(runAiPipeline(options, services)).resolves.toMatchObject({ calls: 2, errors: { 'enrich/ungrounded': 1 } })
  await expect(runAiPipeline(options, services)).resolves.toMatchObject({ calls: 0, errors: {} })
  reject = false
  await pool.query('UPDATE articles SET body_paragraphs=$1::jsonb WHERE id=$2', [JSON.stringify(['正文已核实更新。']), id])
  await expect(runAiPipeline(options, services)).resolves.toMatchObject({ calls: 2, enriched: 1, errors: {} })
})

it('历史 m4-1 精读不盲目重跑且继续参与归组，新文章写入 m4-2，refresh 可按需升级', async () => {
  const [legacyId, freshId] = await seed([
    { title: '智能建造历史方案' },
    { sourceId: 'official-suzhou', column: 'notices', title: '智能建造新落实通知' },
  ])
  const { services, fetch } = mockPipeline()
  expect(await runAiPipeline({ ...common, decisionsOnly: true }, services)).toMatchObject({ decided: 2, enriched: 0 })
  const [legacyCandidate] = (await pendingArticles(pool, 2)).filter(a => a.id === legacyId)
  await pool.query(`INSERT INTO article_ai_enrichments
    (article_id,content_hash,summary,key_points,tags,importance_score,importance_reason,provider,model,prompt_version)
    VALUES ($1,$2,'历史精读摘要','["历史要点一","历史要点二"]','["智能建造"]',72,'核心赛道直通','gemini','gemini-3.8-flash','m4-1')`,
  [legacyId, legacyCandidate.enrichmentHash])

  expect((await pendingArticles(pool, 5)).map(a => a.id)).toEqual([freshId])
  expect(await runAiPipeline({ ...common, skipBrief: true }, services)).toMatchObject({
    decided: 0, enriched: 1, calls: 2, cluster: { groups: 1, skipped: false }, errors: {},
  })
  expect((await pool.query('SELECT article_id,prompt_version FROM article_ai_enrichments ORDER BY article_id')).rows).toEqual([
    { article_id: legacyId, prompt_version: 'm4-1' },
    { article_id: freshId, prompt_version: 'm4-2' },
  ])
  expect((await pool.query('SELECT array_agg(article_id ORDER BY article_id) AS ids FROM event_cluster_articles')).rows)
    .toEqual([{ ids: [legacyId, freshId] }])

  // 显式 refresh=true 可将历史 m4-1 升级为 m4-2
  const refreshed = await enrichArticle(new AiClient(new Budget(2), env, fetch), legacyCandidate, pool, fetch, undefined, true)
  expect(refreshed).toBeTruthy()
  expect((await pool.query('SELECT prompt_version FROM article_ai_enrichments WHERE article_id=$1', [legacyId])).rows[0].prompt_version)
    .toBe('m4-2')
})

it('归组跨年回溯上位文件，纳入含书名号或高分 L1 跨源配套文并脱敏，同时排除低分与个人名单 L1', async () => {
  const [centralL2, quotedL1, highScoreL1, lowNoiseL1, personalL1] = await seed([
    { title: '关于印发《智能建造试点方案》的通知', publishedAt: '2019-03-01' },
    { sourceId: 'official-suzhou', column: 'notices', title: '常规转发《智能建造试点方案》的工作通知',
      body: ['各地抓好落实，联系邮箱 leak@example.test 电话 13800001234。'] },
    { sourceId: 'official-suzhou', column: 'notices', title: '常规重点推进工作通知', body: ['重点推进智能建造试点工作。'] },
    { sourceId: 'official-suzhou', column: 'notices', title: '常规一般工作交流', body: ['例行交流会议。'] },
    { sourceId: 'official-suzhou', column: 'notices', title: '常规转发《智能建造试点方案》专家名单的公告', body: ['专家名单详见附表。'] },
  ])
  const clusterInputs: unknown[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    const body = JSON.parse(String(options?.body))
    if (String(url).endsWith('/decisions')) {
      const input = JSON.parse(body.input.split('\n').at(-1))
      if (input.title.includes('印发《智能建造试点方案》')) return decisionReply(body.questions, { core: true, score: 3 })
      if (input.title.includes('重点推进')) return decisionReply(body.questions, { core: false, score: 2.7, docType: '行业动态' })
      return decisionReply(body.questions, { core: false, score: 1, docType: '行业动态' })
    }
    const input = JSON.parse(body.contents[0].parts[0].text)
    if (Array.isArray(input)) {
      clusterInputs.push(input)
      return writingReply({ groups: [{
        title: '智能建造试点方案', summary: '中央原发试点方案并由苏州跟进落实。',
        articleIds: [centralL2, quotedL1], tags: ['智能建造'], roles: { [centralL2]: '中央原发', [quotedL1]: '地方落实' },
      }] })
    }
    return writingReply(writing)
  })
  const res = await runAiPipeline({ ...common, skipBrief: true }, { env, pool, fetch })
  expect(res).toMatchObject({ enriched: 1, cluster: { groups: 1, skipped: false }, errors: {} })
  expect(clusterInputs).toHaveLength(1)
  const sent = clusterInputs[0] as { id: number; summary: string }[]
  expect(sent.map(x => x.id).sort((a, b) => a - b)).toEqual([centralL2, quotedL1, highScoreL1])
  expect(sent.map(x => x.id)).not.toContain(lowNoiseL1)
  expect(sent.map(x => x.id)).not.toContain(personalL1)
  expect(JSON.stringify(sent)).not.toMatch(/leak@example\.test|13800001234/)
})

it('B02/N05 回归：L1 归组排除受保护记录、政策裁剪文禁用旧摘要，全组被拒时不写入归组指纹', async () => {
  const [centralL2, guardedL1, trimmedL2] = await seed([
    { title: '关于印发《绿色建筑行动方案》的通知', body: ['提出新建建筑全面执行绿色建筑标准。'] },
    { sourceId: 'official-suzhou', column: 'notices', title: '常规转发《绿色建筑行动方案》的通知', body: ['详见官网附件。'] },
    { sourceId: 'official-suzhou', column: 'notices', title: '关于发布《2026年智能建造新技术推广目录》并加强应用管理的通知',
      body: [
        '一、适用范围与推广要求：各市住房城乡建设主管部门应当将目录内智能建造与绿色建筑新技术纳入工程设计审查和施工质量安全监督重点，鼓励政府投资工程和大型公共建筑优先采用成熟适用工艺装备，严禁在新建项目中使用已明令淘汰的落后技术。',
        '二、动态调整与监督管理：各级主管部门要建立季度调度和动态评估机制，按要求组织示范应用并每半年报送实施成效，对存在质量安全隐患或弄虚作假的技术项目及时清出推广目录。',
        '附件：2026年新技术目录清单',
      ],
      attachments: [{ name: '2026年目录清单.xlsx', url: 'https://zfcjj.suzhou.gov.cn/list.xlsx' }] },
  ])
  const baseFetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    const body = JSON.parse(String(options?.body))
    if (String(url).endsWith('/decisions')) {
      const input = JSON.parse(body.input.split('\n').at(-1))
      if (input.title.includes('常规转发')) return decisionReply(body.questions, { core: false, score: 1, docType: '行业动态' })
      return decisionReply(body.questions, { core: true, score: 3 })
    }
    return writingReply(writing)
  })
  await runAiPipeline({ ...common, skipBrief: true, skipCluster: true }, { env, pool, fetch: baseFetch })

  // 给 guardedL1 写入 release_guard（永久仅分类保护记录）
  await pool.query(`INSERT INTO article_ai_release_guard(article_id,content_hash)
    SELECT article_id,content_hash FROM article_ai_decisions WHERE article_id=$1`, [guardedL1])
  // 给 trimmedL2 模拟旧历史 summary（经 publicInput 政策裁剪后绝不能复用旧历史 summary）
  await pool.query(`UPDATE article_ai_enrichments SET summary='旧历史未裁剪摘要' WHERE article_id=$1`, [trimmedL2])

  const state = new AiRunState(env)
  try {
    const seenPayloads: { id: number; summary: string }[][] = []
    let failAll = true
    const clusterFetch = vi.fn<typeof globalThis.fetch>(async (_url, options) => {
      const body = JSON.parse(String(options?.body))
      const gemini = !!body.contents
      const input = JSON.parse(gemini ? body.contents[0].parts[0].text : body.messages[1].content)
      seenPayloads.push(input)
      if (failAll) {
        return writingReply({ groups: [{ title: '伪造组', summary: '按建发（2029）99号办理。', articleIds: [centralL2, trimmedL2] }] }, gemini)
      }
      return writingReply({ groups: [{ title: '绿色建筑行动方案', summary: '推进绿色建筑与智能建造新技术应用。',
        articleIds: [centralL2, trimmedL2], roles: { [centralL2]: '中央原发', [trimmedL2]: '地方落实' } }] }, gemini)
    })
    await expect(clusterEvents(pool, new AiClient(new Budget(2), env, clusterFetch), day, { state })).rejects.toThrow('all_groups_rejected')
    // 全组被拒不得写入 clusterFingerprint
    expect(state.clusterFingerprint()).toBeUndefined()
    // 校验 B02：guardedL1 被排除，trimmedL2 使用裁剪后的安全摘录而非旧历史 summary
    expect(seenPayloads[0].map(x => x.id).sort((a, b) => a - b)).toEqual([centralL2, trimmedL2])
    expect(seenPayloads[0].find(x => x.id === trimmedL2)?.summary).not.toContain('旧历史未裁剪摘要')
    expect(seenPayloads[0].find(x => x.id === trimmedL2)?.summary).toContain('适用范围与推广要求')

    failAll = false
    await expect(clusterEvents(pool, new AiClient(new Budget(2), env, clusterFetch), day, { state })).resolves.toMatchObject({ groups: 1, skipped: false })
    expect(state.clusterFingerprint()).toBeTruthy()
  } finally { state.close() }
})

it('AiRunState scope 保持基于稳定常量 m4-1，升级精读版本不清空历史失败与归组指纹', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { dirname, join } = await import('node:path')
  const { hash } = await import('../../src/ai/types.js')
  const state = new AiRunState(env)
  try {
    state.saveClusterFingerprint('fp-legacy')
    expect(state.clusterFingerprint()).toBe('fp-legacy')
  } finally { state.close() }
  const db = new DatabaseSync(join(dirname(env.SCHEDULER_STATE_PATH), 'ai-state.sqlite'))
  try {
    const row = db.prepare('SELECT scope, fingerprint FROM cluster_input').get() as { scope: string; fingerprint: string }
    expect(row).toEqual({
      scope: hash(['postgres://localhost:5432/construction_watch', 'm4-1']),
      fingerprint: 'fp-legacy',
    })
  } finally { db.close() }
})

it('近三天新文先于旧政策分类，积压不拖延当日内容', async () => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
  await seed([
    { title: '旧政策规划方案', publishedAt: '2026-01-05' },
    { sourceId: 'official-suzhou', column: 'notices', title: '今日工作动态', publishedAt: today },
  ])
  expect((await pendingDecisions(pool, 2)).map(a => a.title)).toEqual(['今日工作动态', '旧政策规划方案'])
})

it('默认超过 150 次仍可补近三日缺项，跳过启用前的库存和已完成的步骤', async () => {
  await seed([{ title: '历史试点', publishedAt: '2026-12-07' }])
  const { services } = mockPipeline()
  await runAiPipeline({ ...common, decisionsOnly: true }, services)
  await seed([{ title: '历史待分类', publishedAt: '2026-12-07' },
    { title: '前天试点', publishedAt: '2026-12-08' }, { title: '今日试点' }])
  await pool.query(`INSERT INTO llm_usage_ledger(usage_date,task_kind,provider,model,status)
    SELECT $1::date,'decide_article','gemini','fixture','ok' FROM generate_series(1,150)`, [beijingDay()])
  const opts = { ...common, recentOnly: true, skipCluster: true }
  expect(await runAiPipeline({ ...opts, dailyCap: 150 }, services)).toMatchObject({ calls: 0 })
  expect(await runAiPipeline(opts, services)).toMatchObject({ decided: 2, enriched: 2, calls: 4 })
  expect(await runAiPipeline(opts, services)).toMatchObject({ calls: 0 })
  expect((await pendingArticles(pool, 5)).map(a => a.title)).toEqual(['历史试点'])
  expect((await pendingDecisions(pool, 5)).map(a => a.title)).toEqual(['历史待分类'])
})

it('北京时间启用后首次入库的旧稿跨班补缺，新稿优先，复核存量和重复执行不再计费', async () => {
  const firstSeen = '2026-12-27T16:00:00Z'
  await seed([
    { title: '存量复核', firstSeen: '2026-12-27T15:59:59Z' },
    { title: '历史规划', firstSeen },
    { title: '尚未入库', firstSeen: '2027-01-01T16:00:00Z' },
    { title: '未来发文', firstSeen, publishedAt: '2027-01-02' },
    { title: '今日试点', firstSeen, publishedAt: '2026-12-28', sourceId: 'official-suzhou', column: 'notices' },
  ])
  const { services, inputs } = mockPipeline()
  const opts = { briefDate: '2026-12-28', recentOnly: true, skipCluster: true, maxArticles: 1 }
  expect(await runAiPipeline(opts, services)).toMatchObject({ decided: 2, enriched: 1, calls: 3 })
  expect(inputs.map(x => (x.input as { title: string }).title)).toEqual(['今日试点', '历史规划', '今日试点'])
  const later = { ...opts, briefDate: '2027-01-01' }
  expect(await runAiPipeline(later, services)).toMatchObject({ decided: 0, enriched: 1, calls: 1 })
  expect(inputs.at(-1)?.input).toMatchObject({ title: '历史规划' })
  expect(await runAiPipeline(later, services)).toMatchObject({ calls: 0 })
})
