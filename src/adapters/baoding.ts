import type { AdapterColumnResult, AdapterContext, CandidateArticle, ColumnDefinition, SourceAdapter } from '../contracts/index.js'
import { extractAttachments } from '../shared/attachments.js'
import { resolvePublicationDate } from '../shared/date.js'
import { extractBodyBlocks, extractBodyParagraphs, extractExcerptParagraphs, isMediaOnly } from '../shared/html.js'
import { auditUrl, canonicalizeUrl, hasAttachmentSuffix, isAllowedUrl, isDownloadPath } from '../shared/url.js'

const defaultPublisher = '保定市住房和城乡建设局'
const ownAgency = /^(?:admin|本站|本网|市住建局|保定市住建局|保定市住房和城乡建设局)$/i
const defaultItemId = '221'
const pageSize = 10
const attachmentOnlyNotice = '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。'

interface BaodingListItem {
  id?: number | string
  titles?: unknown
  createTime?: unknown
}

interface BaodingListResponse {
  list?: BaodingListItem[]
  count?: number
}

interface BaodingArticleResponse {
  id?: number | string
  titles?: unknown
  createTime?: unknown
  contents?: unknown
  contentSource?: unknown
  departmentName?: unknown
}

interface QueuedRow {
  id: string
  url: string
  title: string
  listDate?: string
}

function resolveItemId(entryUrl: string): string {
  const item = new URL(entryUrl).searchParams.get('item')?.trim()
  return item && /^\d+$/.test(item) ? item : defaultItemId
}

function cleanPublisher(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text || ownAgency.test(text)) return undefined
  return text
}

async function readDetail(
  row: QueuedRow,
  column: ColumnDefinition,
  ctx: AdapterContext,
  result: AdapterColumnResult,
): Promise<CandidateArticle> {
  const dateOptions = { listDate: row.listDate, allowTwoDigitYear: column.allowTwoDigitYear }
  const article: CandidateArticle = {
    sourceId: column.sourceId,
    columnId: column.columnId,
    title: row.title,
    publisher: defaultPublisher,
    originalUrl: row.url,
    canonicalUrl: canonicalizeUrl(row.url),
    ...resolvePublicationDate(dateOptions),
    excerptParagraphs: [],
    bodyParagraphs: [],
    bodyStatus: 'fetch_failed',
    attachments: [],
  }
  const detailEndpoint = new URL('/webs/getArticle?id=' + encodeURIComponent(row.id), column.entryUrl).href
  let data: BaodingArticleResponse
  try {
    const res = await ctx.fetchJson<BaodingArticleResponse>(detailEndpoint, {
      detailUrl: row.url,
      method: 'POST',
      headers: { Referer: row.url },
      signal: ctx.signal,
    })
    data = res.data
  } catch {
    ctx.signal?.throwIfAborted()
    return article
  }
  result.stats.detailPagesFetched++

  const detailTitle = typeof data?.titles === 'string' ? data.titles.replace(/\s+/g, ' ').trim() : ''
  article.title = detailTitle || row.title

  const detailDate = typeof data?.createTime === 'string' ? data.createTime.trim() : undefined
  Object.assign(article, resolvePublicationDate({
    ...dateOptions,
    detailDate,
    detailSource: 'detail_body',
  }))

  article.publisher = cleanPublisher(data?.contentSource)
    || cleanPublisher(data?.departmentName)
    || defaultPublisher

  if (typeof data?.contents !== 'string') {
    article.bodyStatus = 'unknown_template'
    return article
  }
  const fragment = data.contents
  article.bodyParagraphs = extractBodyParagraphs(fragment)
  article.bodyBlocks = extractBodyBlocks(fragment)
  article.excerptParagraphs = extractExcerptParagraphs(fragment)
  article.bodyStatus = !fragment.trim() ? 'unknown_template' : isMediaOnly(fragment) ? 'media_only' : 'ok'

  const { attachments, rejected } = extractAttachments(fragment, row.url, column.allowedAttachmentHosts)
  article.attachments = attachments
  if (!article.excerptParagraphs.length && article.attachments.length > 0) {
    article.excerptParagraphs = [attachmentOnlyNotice]
    article.bodyStatus = 'ok'
  }
  for (const link of rejected) {
    result.diagnostics.push({
      sourceId: column.sourceId,
      columnId: column.columnId,
      severity: 'warn',
      kind: 'attachment_rejected',
      url: auditUrl(row.url),
      message: link.reason,
      evidence: { url: link.url },
    })
  }
  return article
}

// 保定住建 SPA：列表 POST /web/getContent（表单），详情 POST /webs/getArticle?id=N，原文地址 /show.html?id=N。
const adapter: SourceAdapter = {
  sourceId: 'official-baoding',
  async collectColumn(column, ctx) {
    const result: AdapterColumnResult = {
      sourceId: column.sourceId,
      columnId: column.columnId,
      articles: [],
      diagnostics: [],
      stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 },
    }
    const itemId = resolveItemId(column.entryUrl)
    const listEndpoint = new URL('/web/getContent', column.entryUrl).href
    const unique = new Map<string, QueuedRow>()

    for (let page = 1; page <= ctx.maxPages; page++) {
      let data: BaodingListResponse
      try {
        const res = await ctx.fetchJson<BaodingListResponse>(listEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: column.entryUrl,
          },
          body: new URLSearchParams({ id: itemId, page: String(page), pagesize: String(pageSize) }),
          signal: ctx.signal,
        })
        data = res.data
      } catch {
        ctx.signal?.throwIfAborted()
        result.diagnostics.push({
          sourceId: column.sourceId,
          columnId: column.columnId,
          kind: 'column_failed',
          severity: 'error',
          url: auditUrl(listEndpoint),
          message: '栏目列表抓取失败',
          evidence: { page },
        })
        break
      }
      if (!Array.isArray(data?.list)) {
        result.diagnostics.push({
          sourceId: column.sourceId,
          columnId: column.columnId,
          kind: 'column_failed',
          severity: 'error',
          url: auditUrl(listEndpoint),
          message: '保定列表 JSON 格式异常',
          evidence: { page },
        })
        break
      }
      result.stats.pagesFetched++
      const previous = unique.size
      for (const item of data.list) {
        const id = item?.id !== undefined && item?.id !== null ? String(item.id).trim() : ''
        const title = typeof item?.titles === 'string' ? item.titles.replace(/\s+/g, ' ').trim() : ''
        if (!id || !/^\d+$/.test(id) || !title) continue
        const url = new URL('/show.html?id=' + id, column.entryUrl).href
        if (!isAllowedUrl(url, column.allowedHosts) || hasAttachmentSuffix(url) || isDownloadPath(new URL(url))) continue
        const key = canonicalizeUrl(url)
        if (!unique.has(key)) {
          const listDate = typeof item.createTime === 'string' ? item.createTime.trim() : undefined
          unique.set(key, { id, url, title, listDate })
        }
      }
      if (unique.size === previous || data.list.length < pageSize) break
    }

    result.stats.listItemsFound = unique.size
    const entries = [...unique.values()].filter(row => !ctx.wantDetail || ctx.wantDetail(row.url, row.title)).entries()
    async function worker() {
      for (const [i, row] of entries) {
        result.articles[i] = await readDetail(row, column, ctx, result)
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, unique.size) }, worker))
    return result
  },
}

export default adapter
