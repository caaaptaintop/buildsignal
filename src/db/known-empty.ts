import type {CandidateArticle, ColumnDiagnostic} from '../contracts/index.js'
import {validateAttachment} from '../shared/attachments.js'
import {sources} from '../sources/whitelist.js'

// 历史三条仍按原身份恢复，新公告只要满足同一组可复核规则即可发布。
const directory = 'https://zfcxjs.tj.gov.cn/xxgk_70/tzgg/202607/'
const bulletins = [['7339770','2026-12-15'], ['7339772','2026-12-08'], ['7339773','2026-12-03']]
const titlePattern = /^天津市特殊建设工程消防验收及建设工程消防验收备案信息公示[（(][^（）()]+[）)]$/u

export function knownEmptyNotice(a: CandidateArticle, diagnostics: ColumnDiagnostic[]) {
  return a.rawMeta?.emptyNotice === true && matchesBulletin(a, diagnostics)
}

function matchesBulletin(a: CandidateArticle, diagnostics: ColumnDiagnostic[]) {
  const column = sources.find(s => s.sourceId === 'official-tianjin')?.columns.find(c => c.columnId === 'notices')
  const trustedDate = a.dateEvidence.some(e => e.normalized === a.publishedAt &&
    ['detail_meta', 'detail_body', 'list_row'].includes(e.source))
  if (a.sourceId !== 'official-tianjin' || a.columnId !== 'notices' || !column ||
      a.bodyStatus !== 'ok' || a.bodyParagraphs?.length !== 0 || a.excerptParagraphs.length || a.bodyBlocks?.length ||
      !a.attachments.length || !trustedDate || !titlePattern.test(a.title) || diagnostics.length !== 1 ||
      diagnostics[0].kind !== 'parse_error' || diagnostics[0].message !== '原题或正文节选为空') return false
  return a.attachments.every(link => !validateAttachment(link, column.allowedAttachmentHosts))
}

import type {PoolClient} from 'pg'
import {assessArticle} from './articles.js'

export async function restoreBulletins(db: PoolClient) {
  const column = sources.find(s => s.sourceId === 'official-tianjin')!.columns.find(c => c.columnId === 'notices')!
  const {rows} = await db.query(`SELECT id,source_id AS "sourceId",column_id AS "columnId",title,publisher,
    original_url AS "originalUrl",canonical_url AS "canonicalUrl",published_at::text AS "publishedAt",
    published_at_evidence AS "dateEvidence",body_status AS "bodyStatus",body_blocks AS "bodyBlocks",
    body_paragraphs AS "bodyParagraphs",excerpt_paragraphs AS "excerptParagraphs",raw->'meta' AS "rawMeta",
    raw->'attachments' AS attachments,quarantine_evidence AS evidence FROM articles a
    WHERE source_id=$1 AND column_id=$2 AND original_url=ANY($3::text[]) AND publication_status='quarantined'
      AND quarantine_reason='parse_error' AND raw->>'readingScope' IS NULL
      AND NOT EXISTS(SELECT 1 FROM article_ai_holds WHERE article_id=a.id)
    FOR UPDATE`, [column.sourceId, column.columnId, bulletins.map(([id]) => directory + 't20260722_' + id + '.html')])
  for (const row of rows) {
    if (!Array.isArray(row.evidence) || !matchesBulletin(row, row.evidence)) continue
    const assessed = assessArticle(column, row)
    if (!assessed.record || !matchesBulletin(row, assessed.diagnostics)) continue
    await db.query(`UPDATE articles SET publication_status='published',quarantine_reason=NULL,
      raw=raw||'{"readingScope":"title_only"}'::jsonb WHERE id=$1`, [row.id])
  }
}
