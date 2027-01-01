import { readFile } from 'node:fs/promises'
import pg, { type Pool } from 'pg'
import { expect, it, vi } from 'vitest'
import type { PublicArticleAi, PublicArticleDecision } from '../../src/contracts/index.js'
import { exportPublicSiteSnapshot } from '../../src/db/snapshot.js'
import { articleInputs, decisionPromptVersion } from '../../src/ai/decision.js'
import { currentL2Inputs, enrichmentPromptVersion } from '../../src/ai/enrich.js'

it('关闭模式连 AI 表名都不查询，快照保持原有形状', async ({ onTestFinished }) => {
  vi.stubEnv('MODEL_CALLS_ENABLED', 'false')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const query = vi.fn(async (sql: string) => ({ rows: sql.includes('FROM v_public_articles') ? [{ id: 1, title: '' }] : [] }))
  const release = vi.fn()
  const pool = { connect: async () => ({ query, release }) } as unknown as Pool
  const snapshot = await exportPublicSiteSnapshot(pool)
  expect(snapshot).toMatchObject({ modelCallsEnabled: false, articles: [{ id: 1 }] })
  expect(Object.keys(snapshot).sort()).toEqual(['articles', 'generatedAt', 'modelCallsEnabled', 'schemaVersion', 'siteBaseUrl', 'sources'])
  expect(snapshot.articles[0]).not.toHaveProperty('ai')
  expect(snapshot.articles[0]).not.toHaveProperty('decision')
  expect(query.mock.calls.map(([sql]) => sql).join('\n')).not.toMatch(/article_ai_decisions|article_ai_enrichments|event_cluster|daily_briefs|llm_usage_ledger/)
  expect(query.mock.calls[0][0]).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  expect(release).toHaveBeenCalledOnce()
})

it('临时 PG 导出真实 AI 值，并整期拒发含无效引用的事件组与日报', async ({ onTestFinished }) => {
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  const pool = new pg.Pool({ connectionString: process.env.SNAPSHOT_TEST_DATABASE_URL ?? 'postgres://localhost:5432/construction_watch',
    max: 1, options: '-c search_path=pg_temp' })
  onTestFinished(async () => { vi.unstubAllEnvs(); await pool.end() })
  for (const migration of ['0001_init.sql', '0002_m3_ai.sql', '0003_first_seen_at.sql']) {
    await pool.query(await readFile(new URL(`../../db/migrations/${migration}`, import.meta.url), 'utf8'))
  }
  expect((await pool.query("SELECT relpersistence FROM pg_class WHERE oid='articles'::regclass")).rows[0].relpersistence).toBe('t')
  await pool.query(`
    INSERT INTO sources VALUES
      ('official-mohurd','甲部门','甲','https://a.example.test/','{}','{}'),
      ('official-beijing','乙部门','乙','https://b.example.test/','{}','{}');
    INSERT INTO source_columns VALUES
      ('official-mohurd','public','公开','https://a.example.test/announcements',true),
      ('official-beijing','public','公开','https://b.example.test/announcements',true),
      ('official-beijing','disabled','停用','https://b.example.test/disabled',false);
    INSERT INTO articles (source_id,column_id,title,publisher,original_url,canonical_url,published_at,
      published_at_evidence,excerpt_paragraphs,body_status,raw,publication_status,quarantine_reason)
    SELECT source_id,column_id,title,'发文机关','https://a.example.test/'||title,'https://a.example.test/'||title,
      '2026-12-10'::date,'[]',excerpt::jsonb,bstatus,'{"attachments":[]}',status,reason FROM (VALUES
      ('official-mohurd','public','公开一','["节选一"]','ok','published',NULL),
      ('official-beijing','public','公开二','["仅节选回退"]','ok','published',NULL),
      ('official-beijing','disabled','停用原文','[]','media_only','published',NULL),
      ('official-beijing','public','隔离原文','[]','media_only','quarantined','fixture'),
      ('official-beijing','public','已删除原文','[]','media_only','published',NULL)) AS a(source_id,column_id,title,excerpt,bstatus,status,reason)`)
  await pool.query(await readFile(new URL('../../db/migrations/0004_decisions_and_fulltext.sql', import.meta.url), 'utf8'))
  await pool.query(await readFile(new URL('../../db/migrations/0005_body_blocks.sql', import.meta.url), 'utf8'))
  await pool.query(await readFile(new URL('../../db/migrations/0006_public_view_enabled_columns.sql', import.meta.url), 'utf8'))
  await pool.query(await readFile(new URL('../../db/migrations/0007_ai_holds.sql', import.meta.url), 'utf8'))
  await pool.query(await readFile(new URL('../../db/migrations/0008_local_editions.sql', import.meta.url), 'utf8'))
  await pool.query(await readFile(new URL('../../db/migrations/0009_public_service.sql', import.meta.url), 'utf8'))
  await pool.query(await readFile(new URL('../../db/migrations/0010_collection_repairs.sql', import.meta.url), 'utf8'))
  const migrated = await pool.query('SELECT id, body_paragraphs FROM v_public_articles WHERE id IN (1,2) ORDER BY id')
  expect(migrated.rows).toEqual([
    { id: 1, body_paragraphs: ['节选一'] },
    { id: 2, body_paragraphs: ['仅节选回退'] },
  ])
  await pool.query(`
    UPDATE articles SET body_paragraphs = '["节选一","完整正文二"]' WHERE id = 1;
    UPDATE articles SET body_paragraphs = '[]' WHERE id = 2;
    INSERT INTO article_ai_decisions
      (article_id,content_hash,doc_type,doc_stage,core_tracks,domain_tags,importance_score,low_confidence,tier,tier_reason,provider,model,prompt_version,decided_at)
    VALUES
      (1,'fixture-hash','标准规范','征求意见','["智能建造","绿色建筑"]','["智能建造","绿色建筑","质量安全"]',86,false,'L2','核心赛道征求意见','gemini','gemini-decision-1','d-1','2026-12-10 17:05:00.500+08');
    INSERT INTO article_ai_enrichments
      (article_id,content_hash,summary,key_points,tags,importance_score,importance_reason,event_topic_key,provider,model,prompt_version,enriched_at)
    SELECT id,'fixture-hash',title||'的摘要','["要点甲","要点乙"]','["政策法规"]',72,'评分依据',
      CASE WHEN id=1 THEN '事件主题' END,'fixture-provider','fixture-model','fixture-prompt','2026-12-10 17:10:31.123+08'
    FROM articles WHERE id<>2;
    INSERT INTO event_clusters (cluster_key,title,summary,importance_score,source_count,article_count,latest_published_at,provider,model) VALUES
      ('one','可发事件','公开摘要',72,2,2,'2026-12-10','fixture','fixture'),
      ('two','停用事件文案','停用摘要',72,2,2,'2026-12-10','fixture','fixture'),
      ('three','隔离事件文案','隔离摘要',72,2,2,'2026-12-10','fixture','fixture'),
      ('four','删源事件文案','删源摘要',72,2,2,'2026-12-10','fixture','fixture');
    INSERT INTO event_cluster_articles VALUES
      (1,1,'lead'),(1,2,'member'),(2,1,'member'),(2,3,'member'),(3,1,'member'),(3,4,'member'),(4,1,'member'),(4,5,'member');
    DELETE FROM articles WHERE id=5`)
  const story = (articleIds: unknown[], clusterIds: number[] = []) => ({
    title: '标题', summary: '摘要', articleIds, clusterIds, internal: '只有契约字段可导出',
  })
  const brief = async (day: string, overview: string, sourceIds: unknown, ...items: ReturnType<typeof story>[]) => {
    await pool.query(`INSERT INTO daily_briefs (brief_date,headline,overview,source_article_ids,top_picks,sections,provider,model,generated_at)
      VALUES ($1,'日报',$2,$3::jsonb,$4::jsonb,'[]','fixture','fixture','2026-12-10 12:11:00.123+08')`, [day, overview, JSON.stringify(sourceIds), JSON.stringify(items)])
  }
  await brief('2026-12-10', '可发概览', [1, 2], story([], [1]))
  await brief('2026-12-09', '引用停用信源', [1, 3], story([1]))
  await brief('2026-12-08', '引用隔离文章', [1], story([1]), story([4]))
  await brief('2026-12-07', '引用不可发事件', [1], story([1], [2]))
  await brief('2026-12-06', '日报缺少归组成员的来源', [1], story([1], [1]))
  await brief('2026-12-05', '引用非数字编号', [1], story(['1']))
  await brief('2026-12-04', '来源集合不一致', [1, 2], story([1]))

  const legacy = await exportPublicSiteSnapshot(pool)
  expect(legacy.articles[1]).not.toHaveProperty('decision')
  expect(legacy.articles[1]).not.toHaveProperty('ai')
  await pool.query(`WITH i AS (${articleInputs}) UPDATE article_ai_decisions d SET content_hash=i."contentHash",prompt_version=$1
    FROM i WHERE d.article_id=i.id`, [decisionPromptVersion])
  const stale = await exportPublicSiteSnapshot(pool)
  expect(stale.articles[1].decision?.tier).toBe('L2')
  expect(stale.articles[1]).not.toHaveProperty('ai')
  await pool.query(`WITH i AS (${currentL2Inputs}) UPDATE article_ai_enrichments e SET content_hash=i."enrichmentHash",prompt_version='m4-1'
    FROM i WHERE e.article_id=i.id`, [decisionPromptVersion])
  const legacyM41 = await exportPublicSiteSnapshot(pool)
  expect(legacyM41.articles[1].ai?.summary).toBe('公开一的摘要')
  await pool.query(`WITH i AS (${currentL2Inputs}) UPDATE article_ai_enrichments e SET content_hash=i."enrichmentHash",prompt_version=$2
    FROM i WHERE e.article_id=i.id`, [decisionPromptVersion, enrichmentPromptVersion])
  const snapshot = await exportPublicSiteSnapshot(pool)
  expect(snapshot.modelCallsEnabled).toBe(true)
  expect(snapshot.articles.map(a => a.id)).toEqual([2, 1])
  expect(snapshot.articles[0]).not.toHaveProperty('ai')
  expect(snapshot.articles[0]).not.toHaveProperty('decision')
  expect(snapshot.articles[0].bodyParagraphs).toEqual(['仅节选回退'])
  expect(snapshot.articles[1].bodyParagraphs).toEqual(['节选一', '完整正文二'])
  const expectedDecision: PublicArticleDecision = {
    docType: '标准规范',
    docStage: '征求意见',
    coreTracks: ['智能建造', '绿色建筑'],
    domainTags: ['智能建造', '绿色建筑', '质量安全'],
    importanceScore: 86,
    tier: 'L2',
    tierReason: '核心赛道征求意见',
    lowConfidence: false,
    provider: 'gemini',
    model: 'gemini-decision-1',
    decidedAt: '2026-12-10T09:05:00.500Z',
  }
  expect(snapshot.articles[1].decision).toEqual(expectedDecision)
  const expected: PublicArticleAi = {
    summary: '公开一的摘要', keyPoints: ['要点甲', '要点乙'], tags: ['政策法规'], importanceScore: 72,
    importanceReason: '评分依据', eventTopicKey: '事件主题', attachmentUsed: false, attachmentNotes: null,
    provider: 'fixture-provider', model: 'fixture-model',
    enrichedAt: '2026-12-10T09:10:31.123Z',
  }
  expect(snapshot.articles[1].ai).toEqual(expected)
  vi.stubEnv('MODEL_CALLS_ENABLED', 'false')
  const offline = await exportPublicSiteSnapshot(pool, { includeSavedAi: true })
  expect(offline).toMatchObject({ modelCallsEnabled: true, articles: snapshot.articles,
    dailyBriefs: snapshot.dailyBriefs, clusters: snapshot.clusters })
  expect((await exportPublicSiteSnapshot(pool)).articles[1]).not.toHaveProperty('ai')
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')

  // 验证仅完成决策尚未精读（如 L1）以及精读启用附件字段的场景
  await pool.query(`
    INSERT INTO article_ai_decisions
      (article_id,content_hash,doc_type,doc_stage,core_tracks,domain_tags,importance_score,low_confidence,tier,tier_reason,provider,model,prompt_version,decided_at)
    VALUES
      (2,'fixture-hash-2','监管与许可','常规发布','[]','["建筑市场与资质"]',45,true,'L1','置信度偏低保留列表展示','openai','gpt-6-luna','d-1','2026-12-10 18:00:00.000+08');
    UPDATE article_ai_enrichments SET attachment_used = true, attachment_notes = '已读取附件1技术导则全文' WHERE article_id = 1;
  `)
  await pool.query(`WITH i AS (${articleInputs}) UPDATE article_ai_decisions d SET content_hash=i."contentHash",prompt_version=$1
    FROM i WHERE d.article_id=i.id AND d.article_id=2`, [decisionPromptVersion])
  const enrichedSnap = await exportPublicSiteSnapshot(pool)
  expect(enrichedSnap.articles[0]).not.toHaveProperty('ai')
  expect(enrichedSnap.articles[0].decision).toMatchObject({
    docType: '监管与许可', docStage: '常规发布', coreTracks: [], domainTags: ['建筑市场与资质'],
    importanceScore: 45, tier: 'L1', lowConfidence: true, provider: 'openai', model: 'gpt-6-luna',
  })
  expect(enrichedSnap.articles[1].ai).toMatchObject({
    attachmentUsed: true, attachmentNotes: '已读取附件1技术导则全文',
  })
  await pool.query(`UPDATE article_ai_decisions SET
    domain_tags='["智能建造","绿色建筑","质量安全","BIM与数字住建","工程招投标"]',
    domain_tag_probs='{"智能建造":0.8,"绿色建筑":0.71,"质量安全":0.93,"工程招投标":0.74}',
    core_track_probs='{"BIM与数字住建":0.93}' WHERE article_id=1`)
  const afterTagChange = (await exportPublicSiteSnapshot(pool)).articles[1]
  const ranked = afterTagChange.decision
  expect(afterTagChange).not.toHaveProperty('ai')
  expect(ranked).toMatchObject({
    domainTags: ['BIM与数字住建', '质量安全', '智能建造'], coreTracks: ['BIM与数字住建', '智能建造'],
  })
  expect(ranked).not.toHaveProperty('domainTagProbs')
  expect(snapshot.clusters).toEqual([{ id: 1, title: '可发事件', summary: '公开摘要', tags: [], importanceScore: 72,
    sourceCount: 2, articleCount: 2, latestPublishedAt: '2026-12-10', members: [
      { articleId: 1, role: 'lead' }, { articleId: 2, role: 'member' },
    ] }])
  expect(snapshot.dailyBriefs).toEqual([{ briefDate: '2026-12-10', generatedAt: '2026-12-10T04:11:00.123Z', headline: '日报', overview: '可发概览',
    sourceArticleIds: [1, 2], topPicks: [{ title: '标题', summary: '摘要', articleIds: [], clusterIds: [1] }], sections: [] }])
  expect(snapshot.sources.flatMap(source => source.columns).map(column => column.articleCount)).toEqual([1, 1])

  await pool.query(`UPDATE articles SET body_paragraphs='["改写的正文"]' WHERE id=1`)
  const revised = (await exportPublicSiteSnapshot(pool)).articles[1]
  expect(revised).not.toHaveProperty('decision')
  expect(revised).not.toHaveProperty('ai')

  await pool.query("UPDATE source_columns SET enabled=false WHERE source_id='official-beijing'")
  const after = await exportPublicSiteSnapshot(pool)
  expect(after.articles.map(a => a.id)).toEqual([1])
  expect(after.clusters).toEqual([])
  expect(after.dailyBriefs).toEqual([])
})
