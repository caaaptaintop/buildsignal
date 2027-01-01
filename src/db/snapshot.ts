import {applyLimit} from '../shared/reading-policy.js'
import type { Pool, PoolClient } from 'pg'
import type { PublicArticle, PublicBriefStory, PublicDailyBrief, PublicEventCluster, SiteDataSnapshot } from '../contracts/index.js'
import {loadEditions} from './editions.js'
import { readConfig } from '../shared/config.js'
import { isBodyBlocks } from '../shared/body-blocks.js'
import { normalizeArticleTags } from '../shared/article-tags.js'
import { transaction } from './pool.js'
import { articleInputs, decisionPromptVersion } from '../ai/decision.js'
import { acceptedEnrichmentVersions, enrichmentHashSql } from '../ai/enrich.js'

type BriefRow = Omit<PublicDailyBrief, 'topPicks' | 'sections' | 'sourceArticleIds'>
  & Record<'topPicks' | 'sections' | 'sourceArticleIds', unknown>

function references(value: unknown, allowed: ReadonlySet<number> | ReadonlyMap<number, unknown>): value is number[] {
  return Array.isArray(value) && value.every(id => typeof id === 'number' && allowed.has(id))
    && new Set(value).size === value.length
}

function publicBrief(row: BriefRow, publicIds: ReadonlySet<number>, clusters: ReadonlyMap<number, PublicEventCluster>): PublicDailyBrief | null {
  if (!references(row.sourceArticleIds, publicIds) || !row.sourceArticleIds.length) return null
  const sources = new Set(row.sourceArticleIds)
  const used = new Set<number>()
  const stories = (value: unknown): PublicBriefStory[] | null => {
    if (!Array.isArray(value)) return null
    const result: PublicBriefStory[] = []
    for (const story of value as (Partial<Record<keyof PublicBriefStory, unknown>> | null)[]) {
      if (!story || typeof story.title !== 'string' || typeof story.summary !== 'string'
        || !references(story.articleIds, sources) || !references(story.clusterIds, clusters)
        || !(story.articleIds.length || story.clusterIds.length)) return null
      for (const id of story.clusterIds) {
        for (const { articleId } of clusters.get(id)!.members) {
          if (!sources.has(articleId)) return null
          used.add(articleId)
        }
      }
      story.articleIds.forEach(id => used.add(id))
      result.push({ title: story.title, summary: story.summary, articleIds: story.articleIds, clusterIds: story.clusterIds })
    }
    return result
  }
  const topPicks = stories(row.topPicks), sections = stories(row.sections)
  if (!topPicks || !sections || used.size !== sources.size) return null
  return { briefDate: row.briefDate, generatedAt: row.generatedAt, headline: row.headline, overview: row.overview, topPicks, sections,
    sourceArticleIds: row.sourceArticleIds }
}

export async function exportPublicSiteSnapshot(pool: Pool,
  { includeSavedAi = false }: { includeSavedAi?: boolean } = {}): Promise<SiteDataSnapshot> {
  return transaction(pool, client => readSnapshot(client,includeSavedAi), true)
}

export async function readSnapshot(client:PoolClient,includeSavedAi:boolean):Promise<SiteDataSnapshot>{
  const config = readConfig()
  const { siteBaseUrl } = config
  const modelCallsEnabled = config.modelCallsEnabled || includeSavedAi
    const { rows: articleRows } = await client.query<Omit<PublicArticle, 'ai' | 'decision' | 'bodyBlocks'> & {
      ai?: PublicArticle['ai'] | null
      decision?: PublicArticle['decision'] | null
      bodyBlocks?: unknown
      domainProbs?: unknown
      coreProbs?: unknown
    }>(`
      ${modelCallsEnabled ? `WITH i AS MATERIALIZED (${articleInputs})` : ''}
      SELECT a.id, a.source_id AS "sourceId", s.name AS "sourceName", s.short_name AS "sourceShortName",
        a.column_id AS "columnId", c.name AS "columnName", a.title, a.publisher, a.original_url AS "originalUrl",
        to_char(a.published_at,'YYYY-MM-DD') AS "publishedAt",
        to_char(a.first_seen_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS "firstSeenDay",
        to_char(a.collected_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "collectedAt",
        a.excerpt_paragraphs AS "excerptParagraphs",
        CASE WHEN jsonb_array_length(a.body_paragraphs) > 0 THEN a.body_paragraphs ELSE a.excerpt_paragraphs END AS "bodyParagraphs",
        NULLIF(to_jsonb(a)->'body_blocks','[]'::jsonb) AS "bodyBlocks",
        CASE WHEN a.raw->'meta' ?| ARRAY['ocrText','ocrPages','ocrResult'] THEN 'image'
          WHEN a.raw->>'readingScope' IN ('personal','image','roster','lottery','title_only') THEN a.raw->>'readingScope' END AS "readingLimit",
        a.body_status AS "bodyStatus", a.raw->'attachments' AS attachments
        ${modelCallsEnabled ? `, d.domain_tag_probs AS "domainProbs", d.core_track_probs AS "coreProbs",
        CASE WHEN d.article_id IS NOT NULL THEN jsonb_build_object(
          'docType',d.doc_type,'docStage',d.doc_stage,'coreTracks',d.core_tracks,'domainTags',d.domain_tags,
          'importanceScore',d.importance_score,'tier',d.tier,'tierReason',d.tier_reason,'lowConfidence',d.low_confidence,
          'provider',d.provider,'model',d.model,
          'decidedAt',to_char(d.decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END AS decision,
          CASE WHEN e.article_id IS NOT NULL THEN jsonb_build_object(
          'summary',e.summary,'keyPoints',e.key_points,'tags',e.tags,
          'importanceScore',e.importance_score,'importanceReason',e.importance_reason,'eventTopicKey',e.event_topic_key,
          'attachmentUsed',e.attachment_used,'attachmentNotes',e.attachment_notes,
          'provider',e.provider,'model',e.model,
          'enrichedAt',to_char(e.enriched_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END AS ai` : ''}
      FROM v_public_articles a JOIN sources s USING(source_id) JOIN source_columns c USING(source_id,column_id)
      ${modelCallsEnabled ? `LEFT JOIN i ON i.id=a.id
        LEFT JOIN article_ai_decisions d ON d.article_id=a.id AND d.content_hash=i."contentHash" AND d.prompt_version=$1
        LEFT JOIN article_ai_enrichments e ON e.article_id=a.id AND d.tier='L2'
          AND e.content_hash=${enrichmentHashSql} AND e.prompt_version=ANY($2::text[])` : ''}
      WHERE c.enabled ORDER BY a.published_at DESC, a.id DESC`, modelCallsEnabled ? [decisionPromptVersion, [...acceptedEnrichmentVersions]] : [])
    const articles = articleRows.map(({ ai, decision, bodyBlocks, domainProbs, coreProbs, readingLimit, ...article }) => normalizeArticleTags({
      ...article,...(readingLimit?{readingLimit}:{}),
      ...(isBodyBlocks(bodyBlocks) && bodyBlocks.length ? { bodyBlocks } : {}),
      ...(modelCallsEnabled && decision ? { decision } : {}),
      ...(modelCallsEnabled && ai ? { ai } : {}),
    }, domainProbs, coreProbs))
    const { rows } = await client.query(`SELECT s.source_id, s.name, s.short_name, s.home_url, c.column_id,
      c.name AS column_name, c.entry_url FROM sources s JOIN source_columns c USING(source_id)
      WHERE c.enabled ORDER BY s.source_id,c.column_id`)
    const counts = new Map<string, number>()
    for (const a of articles) {
      const key = a.sourceId + '/' + a.columnId
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const bySource = new Map<string, SiteDataSnapshot['sources'][number]>()
    for (const row of rows) {
      const source: SiteDataSnapshot['sources'][number] = bySource.get(row.source_id) ?? {
        sourceId: row.source_id, name: row.name, shortName: row.short_name, homeUrl: row.home_url, columns: [],
      }
      source.columns.push({ columnId: row.column_id, name: row.column_name, entryUrl: row.entry_url,
        articleCount: counts.get(row.source_id + '/' + row.column_id) ?? 0 })
      bySource.set(row.source_id, source)
    }
    const snapshot = { schemaVersion: 1 as const, generatedAt: new Date().toISOString(), siteBaseUrl,
      sources: [...bySource.values()], articles }
    if (!modelCallsEnabled) {articles.forEach(applyLimit);return { ...snapshot, modelCallsEnabled: false }}

    await loadEditions(client,articles)
    articles.forEach(applyLimit)
    const publicIds = new Set(articles.filter(a=>!a.readingLimit).map(article => article.id))
    const { rows: clusters } = await client.query<PublicEventCluster>(`
      SELECT c.id,c.title,c.summary,c.tags,c.importance_score AS "importanceScore",
        c.source_count AS "sourceCount",c.article_count AS "articleCount",
        to_char(c.latest_published_at,'YYYY-MM-DD') AS "latestPublishedAt",
        jsonb_agg(jsonb_build_object('articleId',m.article_id,'role',m.role) ORDER BY m.article_id) AS members
      FROM event_clusters c JOIN event_cluster_articles m ON m.cluster_id=c.id JOIN articles a ON a.id=m.article_id
      GROUP BY c.id HAVING count(*)=c.article_count AND bool_and(m.article_id=ANY($1::int[]))
        AND count(DISTINCT a.source_id)=c.source_count AND c.source_count>=2
      ORDER BY c.latest_published_at DESC,c.id DESC`, [[...publicIds]])
    const clustersById = new Map(clusters.map(cluster => [cluster.id, cluster]))
    const { rows: briefs } = await client.query<BriefRow>(`
      SELECT to_char(brief_date,'YYYY-MM-DD') AS "briefDate",
        to_char(generated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "generatedAt",headline,overview,
        top_picks AS "topPicks",sections,source_article_ids AS "sourceArticleIds"
      FROM daily_briefs ORDER BY brief_date DESC`)
    const dailyBriefs = briefs.map(row => publicBrief(row, publicIds, clustersById)).filter(brief => brief !== null)
    return { ...snapshot, modelCallsEnabled: true, clusters, dailyBriefs }
}
