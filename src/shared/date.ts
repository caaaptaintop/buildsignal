import type { CandidateArticle, DateEvidence } from '../contracts/index.js'

interface DateOptions { allowTwoDigitYear?: boolean; uniquelyBound?: boolean }

// 仅接收适配器定位的单个日期字段；不在标题、整行或整页里搜索日期。
export function normalizePublicationDate(raw: string, options: DateOptions = {}): string | null {
  const match = raw.trim().replace(/^(?:发布日期|发布时间|发布日|发文日期|公开日期|时间)\s*[:：]\s*/, '').match(
    /^(\d{4}|\d{2})[-年/.](\d{1,2})[-月/.](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i,
  )
  if (!match) return null
  const [, year, month, day, hour = '0', minute = '0', second = '0', offset] = match
  if (year.length === 2 && !(options.allowTwoDigitYear && options.uniquelyBound)) return null
  const y = year.length === 2 ? 2000 + Number(year) : Number(year)
  const date = new Date(Date.UTC(y, +month - 1, +day))
  if (y < 1900 || date.getUTCFullYear() !== y || date.getUTCMonth() + 1 !== +month
    || date.getUTCDate() !== +day || +hour > 23 || +minute > 59 || +second > 59) return null
  let offsetMinutes = 480
  if (offset && offset.toUpperCase() === 'Z') offsetMinutes = 0
  else if (offset) {
    const h = Number(offset.slice(1, 3)), m = Number(offset.slice(-2))
    if (h > 23 || m > 59) return null
    offsetMinutes = (offset[0] === '+' ? 1 : -1) * (h * 60 + m)
  }
  date.setUTCMinutes(+hour * 60 + +minute + 480 - offsetMinutes)
  const normalized = date.toISOString().slice(0, 10)
  const today = new Date(Date.now() + 480 * 60000).toISOString().slice(0, 10)
  return normalized <= today ? normalized : null
}

type DateField = string | { raw: string; uniquelyBound: boolean }

export type ResolvedPublicationDate = Pick<CandidateArticle, 'publishedAt' | 'dateEvidence' | 'dateConflict'> & {
  ignoredMetaDate?: string
}

function parseDateField(
  field: DateField | null | undefined,
  source: DateEvidence['source'],
  allowTwoDigitYear?: boolean,
): { evidence: DateEvidence; normalized: string | null } | null {
  if (!field) return null
  const raw = typeof field === 'string' ? field : field.raw
  if (!raw.trim()) return null
  // 字符串表示已定位的文章字段；两位年额外要求显式唯一绑定。
  const bound = typeof field === 'object' && field.uniquelyBound
  const normalized = typeof field === 'object' && !bound ? null :
    normalizePublicationDate(raw, { allowTwoDigitYear, uniquelyBound: bound })
  const expanded = normalized && /\b\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}/.test(raw)
  return {
    evidence: { source, raw, normalized, ...(expanded ? { twoDigitYearExpanded: true } : {}) },
    normalized,
  }
}

export function applyPublicationDate(article: CandidateArticle, resolved: ResolvedPublicationDate) {
  article.publishedAt = resolved.publishedAt
  article.dateEvidence = resolved.dateEvidence
  article.dateConflict = resolved.dateConflict
  if (resolved.ignoredMetaDate) {
    article.rawMeta = { ...article.rawMeta, metaPubDate: resolved.ignoredMetaDate }
  }
}

export function resolvePublicationDate(input: {
  bodyDate?: DateField | null
  metaDate?: DateField | null
  detailDate?: DateField | null
  detailSource?: 'detail_meta' | 'detail_body'
  listDate?: DateField | null
  allowTwoDigitYear?: boolean
}): ResolvedPublicationDate {
  const listRes = parseDateField(input.listDate, 'list_row', input.allowTwoDigitYear)
  const listNorm = listRes?.normalized ?? null

  // 全局共用三源规则：优先采用明确标注的正文发文日期；列表与可见发文日期一致时忽略相冲突的 CMS 元日期，
  // 并留存 ignoredMetaDate 备查；列表正文冲突或缺少列表印证仍按冲突隔离。
  if (input.bodyDate !== undefined || input.metaDate !== undefined) {
    const bodyRes = parseDateField(input.bodyDate, 'detail_body', input.allowTwoDigitYear)
    const metaRes = parseDateField(input.metaDate, 'detail_meta', input.allowTwoDigitYear)
    const bodyNorm = bodyRes?.normalized ?? null
    const metaNorm = metaRes?.normalized ?? null

    if (bodyRes && bodyNorm) {
      if (listRes && listNorm) {
        if (bodyNorm === listNorm) {
          if (metaRes && metaNorm && metaNorm !== bodyNorm) {
            return {
              publishedAt: bodyNorm,
              dateEvidence: [bodyRes.evidence, listRes.evidence],
              dateConflict: null,
              ignoredMetaDate: metaRes.evidence.raw,
            }
          }
          return {
            publishedAt: bodyNorm,
            dateEvidence: metaRes ? [bodyRes.evidence, metaRes.evidence, listRes.evidence] : [bodyRes.evidence, listRes.evidence],
            dateConflict: null,
          }
        }
        return {
          publishedAt: bodyNorm,
          dateEvidence: metaRes ? [bodyRes.evidence, metaRes.evidence, listRes.evidence] : [bodyRes.evidence, listRes.evidence],
          dateConflict: { detailDate: bodyNorm, listDate: listNorm },
        }
      }
      if (metaRes && metaNorm && metaNorm !== bodyNorm) {
        return {
          publishedAt: bodyNorm,
          dateEvidence: [bodyRes.evidence, metaRes.evidence, ...(listRes ? [listRes.evidence] : [])],
          dateConflict: { detailDate: metaNorm, listDate: bodyNorm },
        }
      }
      return {
        publishedAt: bodyNorm,
        dateEvidence: [bodyRes.evidence, ...(metaRes ? [metaRes.evidence] : []), ...(listRes ? [listRes.evidence] : [])],
        dateConflict: null,
      }
    }

    const fallbackEvidence = [...(metaRes ? [metaRes.evidence] : bodyRes ? [bodyRes.evidence] : []), ...(listRes ? [listRes.evidence] : [])]
    return {
      publishedAt: metaNorm ?? listNorm,
      dateEvidence: fallbackEvidence,
      dateConflict: metaNorm && listNorm && metaNorm !== listNorm ? { detailDate: metaNorm, listDate: listNorm } : null,
    }
  }

  const detailRes = parseDateField(input.detailDate, input.detailSource ?? 'detail_meta', input.allowTwoDigitYear)
  const detailNorm = detailRes?.normalized ?? null
  const dateEvidence = [...(detailRes ? [detailRes.evidence] : []), ...(listRes ? [listRes.evidence] : [])]
  return {
    publishedAt: detailNorm ?? listNorm, dateEvidence,
    dateConflict: detailNorm && listNorm && detailNorm !== listNorm ? { detailDate: detailNorm, listDate: listNorm } : null,
  }
}
