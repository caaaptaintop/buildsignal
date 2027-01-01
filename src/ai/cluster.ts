import {publicInput} from '../shared/reading-policy.js'
import {classificationOnly,scannedAttachmentOnly} from '../shared/attachment-policy.js'
import type { Pool } from 'pg'
import { transaction } from '../db/pool.js'
import { eventRoles, sameEvent } from '../shared/event-groups.js'
import { AiClient, maskContacts } from './client.js'
import { articleInputs, decisionPromptVersion, newPaidInput, notUnderRepair } from './decision.js'
import { acceptedEnrichmentVersions, enrichmentHashSql, grounded, legalTags } from './enrich.js'
import type { AiRunState } from './run-state.js'
import { AiError, candidateEvidence, domainTags, hash, knownIds, object, text, type Candidate } from './types.js'

export type L2Candidate = Candidate
interface EventGroup {
  key: string; title: string; summary: string; tags: Candidate['tags']; ids: number[]
  roles: string[]; sourceCount: number; score: number; latest: string
}

export { eventRoles }
const allowedRoles = new Set<string>(eventRoles)

function compactText(value: string, max: number) {
  const clean = value.replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  return chars.length <= max ? clean : chars.slice(0, max - 1).join('') + '…'
}

const clusterInstructions =
  '从不同来源归纳2–20个真实同事件组。须是同一具体文件、标准、项目或专项行动，优先识别「中央原发→官方解读/省级转发/地方落实/配套细则/申报征集/阶段公示/办理结果」的跨源传导链：对照成员 title 与 summary 中逐字相同的正式文件名、标准名及年度。' +
  '可识别中央政策与地方落实、同一标准的征求意见与正式发布/配套实施。须有明确名称/文件或成员各自明示的同一具体项目，严禁把各省独立的年报、常规名单、考试或泛泛同类执法拼在一起。证据不足可少列或留空。每篇只用一次。' +
  '跨年引用不设时间上限。核对文号、发文机关、年度和批次，区分明确落实、修订、并行实践与背景。不得把先于政策的地方行动标成该政策的落实。' +
  '标题使用稳定事项名，已有正式稿不得沿用意见稿标题。summary 最多300字，按原文写明起因和最新变化，不得编造日期、文号、条款或金额，不写统计、编排说明或免责声明，不推断效力或替代关系。' +
  'roles 按各篇实际动作选择，地方文件不得标中央原发。可用角色为' + eventRoles.join('、') + '。' +
  '输出 {"groups":[{"title":"事件名","summary":"起因与最新进展","tags":[],"articleIds":[1,2],"roles":{"1":"中央原发","2":"省级转发"}}]}，编号只许从输入选。tags 只可从' + domainTags.join('、') + '中选择。'

export function validGroups(raw: unknown, articles: L2Candidate[]) {
  const list = object(raw).groups
  if (!Array.isArray(list)) throw new AiError('invalid_groups')
  const allowed = new Set(articles.map(a => a.id)), used = new Set<number>()
  const groups: EventGroup[] = []
  let rejected = 0
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') { rejected++; continue }
    try {
      const g = object(entry)
      const incoming = knownIds(g.articleIds, allowed)
      if (incoming.length < 2) continue
      const title = typeof g.title === 'string' ? g.title.trim() : ''
      const duplicate = groups.findIndex(group => sameEvent(group, { title, ids: incoming }))
      const previous = groups[duplicate]
      if (!previous && groups.length >= 20) continue
      const ids = [...new Set([...(previous?.ids ?? []), ...incoming.filter(id => !used.has(id))])].sort((a, b) => a - b)
      const members = articles.filter(a => ids.includes(a.id))
      const sources = new Set(members.map(a => a.source))
      if (ids.length < 2 || sources.size < 2) continue
      const evidence = members.map(candidateEvidence)
      const summary = grounded(text(g.summary, 300), evidence)
      const validTitle = grounded(text(title, 100), evidence)
      const roles = g.roles && typeof g.roles === 'object' && !Array.isArray(g.roles) ? object(g.roles) : {}
      const group: EventGroup = {
        key: 'm3:' + hash(ids), title: validTitle, summary, tags: legalTags(g.tags), ids,
        roles: ids.map(id => {
          const label = roles[String(id)]
          return typeof label === 'string' && allowedRoles.has(label) ? label
            : previous?.roles[previous.ids.indexOf(id)] ?? '关联发布'
        }),
        sourceCount: sources.size, score: Math.max(...members.map(a => a.score)), latest: members.map(a => a.date).sort().at(-1)!
      }
      if (previous) {
        groups[duplicate] = incoming.length >= previous.ids.length && incoming.every(id => ids.includes(id))
          ? group : { ...group, title: previous.title, summary: previous.summary, tags: previous.tags }
      } else groups.push(group)
      ids.forEach(id => used.add(id))
    } catch (err) {
      if (err instanceof AiError) { rejected++; continue }
      throw err
    }
  }
  if (list.length > 0 && groups.length === 0) throw new AiError('all_groups_rejected')
  return groups
}
export async function clusterEvents(pool: Pool, client: AiClient, day: string,
  { state, enriched, force }: { state?: AiRunState; enriched?: number; force?: boolean } = {}) {
  const { rows: all } = await pool.query<Omit<L2Candidate, 'summary'> & {
    summary: string | null
    bodyParagraphs: string[]
    attachments: { name: string; url: string }[]
    enrichmentHash: string
    tier: string
  }>(`WITH base AS (${articleInputs}),
    classified AS (
      SELECT i.*, d.doc_type AS "docType", d.doc_stage AS "docStage",
        d.domain_tags AS "domainTags", d.importance_score AS "importanceScore", d.tier, d.tier_reason AS "tierReason",
        ${enrichmentHashSql} AS "enrichmentHash"
      FROM base i
      JOIN article_ai_decisions d ON d.article_id=i.id AND d.content_hash=i."contentHash"
      WHERE d.prompt_version=$1 AND i.body_status<>'media_only' AND coalesce(i."readingLimit",'')<>'image'
        AND ${notUnderRepair}
        AND NOT EXISTS(SELECT 1 FROM article_ai_release_guard g WHERE g.article_id=i.id AND g.content_hash IS NULL)
        AND i.published_at <= $3::date
    )
    SELECT i.id, i."bodyParagraphs", i.attachments, i."enrichmentHash", i."sourceId" AS source,
      i."publishedAt" AS date, i.title, i.tier,
      e.summary, i."domainTags" AS tags, i."importanceScore" AS score, e.event_topic_key AS topic
    FROM classified i
    LEFT JOIN article_ai_enrichments e ON e.article_id=i.id AND e.content_hash=i."enrichmentHash"
      AND e.prompt_version = ANY($2::text[])
    WHERE (i.tier='L2' AND e.article_id IS NOT NULL)
       OR (i.tier='L1' AND ${newPaidInput} AND i."tierReason" IS DISTINCT FROM $4 AND i."tierReason" IS DISTINCT FROM $5
           AND (i.title LIKE '%《%》%' OR i."importanceScore" >= 65))
    ORDER BY max(i.first_seen_at) OVER (
      PARTITION BY coalesce(nullif(e.event_topic_key,''), 'article:' || i.id)) DESC,
      i."importanceScore" DESC, i.published_at DESC, i.id DESC
    LIMIT 320`, [decisionPromptVersion, [...acceptedEnrichmentVersions], day, classificationOnly, scannedAttachmentOnly])
  const rows = all.flatMap(raw => {
    const safe = publicInput(raw)
    if (!safe) return []
    const trimmed = safe !== raw
    const derived = compactText(maskContacts(safe.bodyParagraphs.join(' ')), 160) || maskContacts(safe.title)
    const summary = trimmed || !raw.summary ? derived : maskContacts(raw.summary)
    return [{ ...safe, summary, topic: raw.topic ?? null }]
  }).slice(0, 250)
  if (new Set(rows.map(a => a.source)).size < 2) return { groups: 0, skipped: true }
  const payload = rows.map(({ id, source, date, title, summary }) => ({
    id, source, date, title: maskContacts(title), summary: compactText(maskContacts(summary), 180),
  }))
  const fingerprint = hash(rows.map((row, idx) => [row.id, row.enrichmentHash, row.tier, hash(payload[idx].summary)]))
  if (!force && state?.clusterFingerprint() === fingerprint) return { groups: 0, skipped: true, reason: 'unchanged' }
  const result = await client.generate('cluster_events', clusterInstructions, payload, raw => validGroups(raw, rows))
  const groups = result.value
  if (groups.length) await transaction(pool, async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('construction_watch.m3.clusters'))")
    for (const g of groups) {
      const { rows: existing } = await db.query<{
        id: number; key: string; title: string; ids: number[]; roles: string[]; score: number; latest: string; referenced: boolean
      }>(`SELECT c.id,c.cluster_key AS key,c.title,c.importance_score AS score,
          to_char(c.latest_published_at,'YYYY-MM-DD') AS latest,
          array_agg(m.article_id ORDER BY m.article_id) AS ids,array_agg(m.role ORDER BY m.article_id) AS roles,
          EXISTS (SELECT 1 FROM daily_briefs b WHERE (b.top_picks || b.sections)
            @> jsonb_build_array(jsonb_build_object('clusterIds',jsonb_build_array(c.id)))) AS referenced
        FROM event_clusters c JOIN event_cluster_articles m ON m.cluster_id=c.id
        GROUP BY c.id HAVING count(*) FILTER (WHERE m.article_id=ANY($1::int[]))>=1
        ORDER BY count(*) DESC,c.latest_published_at DESC,c.id DESC`, [g.ids])
      const matches = existing.filter(event => sameEvent(event, g))
      const [current] = matches
      const ids = [...new Set([...matches.flatMap(event => event.ids), ...g.ids])].sort((a, b) => a - b)
      const expanded = current && ids.length > current.ids.length
      const key = current && !expanded ? current.key : 'm3:' + hash(ids)
      // 日报引用原成员集合，扩组时只复用未引用的记录。
      const target = expanded ? matches.find(event => event.key === key) ?? matches.find(event => !event.referenced) : current
      const redundant = matches.filter(event => event.id !== target?.id && !event.referenced).map(event => event.id)
      if (redundant.length) await db.query('DELETE FROM event_clusters WHERE id=ANY($1::int[])', [redundant])
      if (current && !expanded && current.ids.length > g.ids.length) continue
      if (target && target.key !== key) await db.query('UPDATE event_clusters SET cluster_key=$1 WHERE id=$2', [key, target.id])
      const roles = ids.map(id => {
        const previous = matches.find(event => event.ids.includes(id))
        return g.roles[g.ids.indexOf(id)] ?? previous?.roles[previous.ids.indexOf(id)] ?? '关联发布'
      })
      const sourceCount = ids.length === g.ids.length ? g.sourceCount : (await db.query<{ count: number }>(
        'SELECT count(DISTINCT source_id)::int AS count FROM articles WHERE id=ANY($1::int[])', [ids])).rows[0].count
      const { rows: [cluster] } = await db.query(`INSERT INTO event_clusters
        (cluster_key,title,summary,tags,importance_score,source_count,article_count,latest_published_at,provider,model)
        VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (cluster_key) DO UPDATE SET title=EXCLUDED.title,summary=EXCLUDED.summary,tags=EXCLUDED.tags,
        importance_score=EXCLUDED.importance_score,source_count=EXCLUDED.source_count,article_count=EXCLUDED.article_count,
        latest_published_at=EXCLUDED.latest_published_at,provider=EXCLUDED.provider,model=EXCLUDED.model,
        updated_at=clock_timestamp()
        WHERE (event_clusters.title,event_clusters.summary,event_clusters.tags,event_clusters.importance_score,
          event_clusters.source_count,event_clusters.article_count,event_clusters.latest_published_at,event_clusters.provider,event_clusters.model)
        IS DISTINCT FROM (EXCLUDED.title,EXCLUDED.summary,EXCLUDED.tags,EXCLUDED.importance_score,
          EXCLUDED.source_count,EXCLUDED.article_count,EXCLUDED.latest_published_at,EXCLUDED.provider,EXCLUDED.model)
        RETURNING id`, [key, g.title, g.summary, JSON.stringify(g.tags), Math.max(g.score, ...matches.map(event => event.score)),
      sourceCount, ids.length, [g.latest, ...matches.map(event => event.latest)].sort().at(-1), result.provider, result.model])
      const id = cluster?.id ?? (await db.query('SELECT id FROM event_clusters WHERE cluster_key=$1',[key])).rows[0].id
      await db.query(`INSERT INTO event_cluster_articles (cluster_id,article_id,role)
        SELECT $1,member,role FROM unnest($2::int[],$3::text[]) AS m(member,role)
        ON CONFLICT (cluster_id,article_id) DO UPDATE SET role=EXCLUDED.role
        WHERE event_cluster_articles.role IS DISTINCT FROM EXCLUDED.role`, [id, ids, roles])
    }
  })
  state?.saveClusterFingerprint(fingerprint)
  return { groups: groups.length, skipped: false }
}
