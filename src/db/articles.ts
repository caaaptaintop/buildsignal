import {readingScope} from '../shared/reading-policy.js'
import type { PoolClient } from 'pg'
import type { AttachmentLink, CandidateArticle, ColumnDefinition, ColumnDiagnostic } from '../contracts/index.js'
import { normalizePublicationDate } from '../shared/date.js'
import { isBodyBlocks } from '../shared/body-blocks.js'
import { validateAttachment } from '../shared/attachments.js'
import { auditUrl, canonicalizeUrl, hasAttachmentSuffix, isAllowedUrl, isDownloadPath } from '../shared/url.js'

export function assessArticle(c: ColumnDefinition, article: CandidateArticle) {
  const diagnostics: ColumnDiagnostic[] = []
  const warn = (kind: ColumnDiagnostic['kind'], message: string, evidence: Record<string, unknown>) => {
    diagnostics.push({ sourceId: c.sourceId, columnId: c.columnId, url: auditUrl(article.originalUrl),
      severity: 'warn', kind, message, evidence })
  }
  const key = article.canonicalUrl ?? article.originalUrl
  const validIdentity = c.enabled && c.sourceId === article.sourceId && c.columnId === article.columnId
    && [article.originalUrl, key].every(value => isAllowedUrl(value, c.allowedHosts)
      && !hasAttachmentSuffix(value) && !isDownloadPath(new URL(value)))
  if (!validIdentity) {
    warn('parse_error', '条目身份或原文地址未通过栏目校验', {})
    return { record: null, diagnostics }
  }
  const trusted = article.dateEvidence.filter(e => ['detail_meta', 'detail_body', 'list_row'].includes(e.source) && e.normalized !== null
    && e.normalized === normalizePublicationDate(e.raw, {
      allowTwoDigitYear: c.allowTwoDigitYear, uniquelyBound: e.twoDigitYearExpanded === true,
    }))
  const publishedAt = trusted.some(e => e.normalized === article.publishedAt) ? article.publishedAt : null
  if (!publishedAt) warn('missing_date', '缺少与条目绑定且可复核的发布日期', { dateEvidence: article.dateEvidence })
  if (article.dateConflict || new Set(trusted.map(e => e.normalized)).size > 1) {
    warn('date_conflict', '可信发布日期冲突', { dateConflict: article.dateConflict ?? null, dateEvidence: article.dateEvidence })
  }
  if (article.bodyStatus === 'unknown_template') warn('unknown_template', '详情正文容器未识别', { bodyStatus: article.bodyStatus })
  if (article.bodyStatus === 'fetch_failed') warn('parse_error', '详情抓取失败', { bodyStatus: article.bodyStatus })
  if (!article.title.trim() || (article.bodyStatus === 'ok' && !article.excerptParagraphs.some(p => p.trim()))) {
    warn('parse_error', '原题或正文节选为空', { bodyStatus: article.bodyStatus })
  }
  const quarantine = diagnostics.slice()
  const links = new Map<string, AttachmentLink>()
  for (const link of article.attachments) {
    const reason = validateAttachment(link, c.allowedAttachmentHosts)
    if (reason) warn('attachment_rejected', reason, { url: auditUrl(link.url) })
    else links.set(canonicalizeUrl(link.url), link)
  }
  return { record: { article, titleOnly:false, canonicalUrl: canonicalizeUrl(key), publishedAt, attachments: [...links.values()], quarantine }, diagnostics }
}

type RecordToSave = NonNullable<ReturnType<typeof assessArticle>['record']>

export async function hasBodyBlocks(client: PoolClient) {
  const { rows: [row] } = await client.query<{ supported: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid='articles'::regclass AND attname='body_blocks' AND NOT attisdropped
  ) AS supported`)
  return row.supported
}

export async function upsertArticle(client: PoolClient, record: RecordToSave, bodyBlocksSupported?: boolean) {
  const { article: a, canonicalUrl, publishedAt, quarantine, attachments } = record
  if (a.bodyBlocks !== undefined && !isBodyBlocks(a.bodyBlocks)) throw new Error('文章结构化正文无效')
  const bodyParagraphs = a.bodyParagraphs?.length ? a.bodyParagraphs : a.excerptParagraphs
  const blocksSupported = bodyBlocksSupported ?? await hasBodyBlocks(client)
  // 首次发现时间由插入默认值记录，collected_at 只在抓到可用内容时刷新；
  // 已有发布记录遇隔离结果时保留原记录，防止异常响应覆盖正文或栏目归属。
  const keepExisting = `(excluded.body_status='fetch_failed' AND a.body_status IN ('ok','media_only'))
    OR (excluded.body_status='media_only' AND a.body_status='ok' AND a.publication_status='published')
    OR (excluded.quarantine_reason IS NOT NULL AND a.publication_status='published')
    OR (excluded.raw->>'readingScope'='title_only' AND a.publication_status='published' AND a.raw->>'readingScope' IS DISTINCT FROM 'title_only')`
  const keep = (col: string) => `${col}=CASE WHEN ${keepExisting} THEN a.${col} ELSE excluded.${col} END`
  const { rows } = await client.query<{ id: number }>(`INSERT INTO articles AS a
    (source_id, column_id, title, publisher, original_url, canonical_url, published_at,
     published_at_evidence, excerpt_paragraphs, body_paragraphs, body_status, raw, publication_status, quarantine_reason, quarantine_evidence
     ${blocksSupported ? ', body_blocks' : ''})
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15${blocksSupported ? ",COALESCE($16::jsonb,'[]'::jsonb)" : ''})
    ON CONFLICT (source_id,canonical_url) DO UPDATE SET
      column_id=a.column_id, ${keep('title')}, ${keep('publisher')}, ${keep('original_url')},
      ${keep('published_at')}, ${keep('published_at_evidence')},
      ${keep('excerpt_paragraphs')}, ${keep('body_paragraphs')},
      ${keep('body_status')}, ${keep('raw')},
      ${blocksSupported ? `body_blocks=CASE WHEN ${keepExisting} OR ($16::jsonb IS NULL AND a.body_paragraphs=excluded.body_paragraphs)
        THEN a.body_blocks ELSE excluded.body_blocks END,` : ''}
      ${keep('publication_status')}, ${keep('quarantine_reason')},
      quarantine_evidence=CASE WHEN excluded.raw->>'readingScope'='title_only' OR ${keepExisting} THEN a.quarantine_evidence ELSE excluded.quarantine_evidence END,
      collected_at=CASE WHEN ${keepExisting} THEN a.collected_at ELSE clock_timestamp() END
    RETURNING id`, [a.sourceId, a.columnId, a.title, a.publisher, a.originalUrl, canonicalUrl, publishedAt,
    JSON.stringify(a.dateEvidence), JSON.stringify(a.excerptParagraphs), JSON.stringify(bodyParagraphs), a.bodyStatus,
    JSON.stringify({ attachments, meta: a.rawMeta ?? {}, readingScope:record.titleOnly?'title_only':readingScope({...a,bodyParagraphs,attachments}) }), quarantine.length ? 'quarantined' : 'published',
    quarantine[0]?.kind ?? null, quarantine.length ? JSON.stringify(quarantine) : null,
    ...(blocksSupported ? [a.bodyBlocks === undefined ? null : JSON.stringify(a.bodyBlocks)] : [])])
  return rows[0].id
}

export async function saveDiagnostics(client: PoolClient, runId: number, diagnostics: ColumnDiagnostic[]) {
  for (const d of diagnostics) {
    await client.query(`INSERT INTO collect_diagnostics (run_id,source_id,column_id,severity,kind,url,message,evidence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [runId, d.sourceId, d.columnId, d.severity, d.kind, d.url ? auditUrl(d.url) : null, d.message, JSON.stringify(d.evidence ?? {})])
  }
}
