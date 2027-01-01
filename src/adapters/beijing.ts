import { load, type CheerioAPI } from 'cheerio'
import type { AdapterColumnResult, AdapterContext, CandidateArticle, ColumnDefinition, FetchedDocument, SourceAdapter } from '../contracts/index.js'
import { extractAttachments } from '../shared/attachments.js'
import { applyPublicationDate, resolvePublicationDate } from '../shared/date.js'
import { extractBodyBlocks, extractBodyParagraphs, extractExcerptParagraphs, isMediaOnly } from '../shared/html.js'
import { canonicalizeUrl, hasAttachmentSuffix, isAllowedUrl, isDownloadPath, resolveAbsoluteUrl } from '../shared/url.js'

export interface ListRow {
  url: string
  title: string
  date: string
  publisher?: string
  fileNum?: string
}

export function pageUrl(base: string, href: string, column: ColumnDefinition, path: RegExp) {
  const url = resolveAbsoluteUrl(base, href)
  if (!url || !isAllowedUrl(url, column.allowedHosts) || hasAttachmentSuffix(url)) return null
  const target = new URL(url)
  return path.test(target.pathname) && !isDownloadPath(target) ? url : null
}

interface DetailFields {
  emptyNoticeTitle?: string
  bodyHtml?: string
  attachmentHtml: string
  publisher?: string
  bodyDate?: string
}

// 京津共用同一详情队列。返回列表顺序，即使网络响应乱序。
export async function collectDetails(column: ColumnDefinition, ctx: AdapterContext, rows: ListRow[],
  result: AdapterColumnResult, defaultPublisher: string, fields: ($: CheerioAPI) => DetailFields) {
  const { sourceId, columnId } = column
  result.stats.listItemsFound = rows.length
  // Keep the caller's parallel metadata lookup aligned with the selected rows.
  if (ctx.wantDetail) {
    const selected = rows.filter(row => ctx.wantDetail!(row.url, row.title))
    rows.splice(0, rows.length, ...selected)
  }
  const queue = rows.entries()
  async function worker() {
    for (const [index, row] of queue) {
      ctx.signal?.throwIfAborted()
      const article: CandidateArticle = {
        sourceId, columnId, title: row.title, originalUrl: row.url, canonicalUrl: canonicalizeUrl(row.url),
        publisher: row.publisher || defaultPublisher, ...resolvePublicationDate({ listDate: row.date }),
        bodyStatus: 'fetch_failed', excerptParagraphs: [], bodyParagraphs: [], attachments: [],
        ...(row.fileNum ? { rawMeta: { fileNum: row.fileNum } } : {}),
      }
      result.articles[index] = article
      let doc: FetchedDocument
      try { doc = await ctx.fetchHtml(row.url, { signal: ctx.signal }) }
      catch { ctx.signal?.throwIfAborted(); continue }
      result.stats.detailPagesFetched++
      const $ = load(doc.html)
      const detail = fields($)
      const metaDate = $('meta[name="PubDate" i]').first().attr('content')?.trim()
      applyPublicationDate(article, resolvePublicationDate({
        bodyDate: detail.bodyDate?.trim() || undefined,
        metaDate,
        listDate: row.date,
        allowTwoDigitYear: column.allowTwoDigitYear,
      }))
      article.publisher = row.publisher || detail.publisher || defaultPublisher
      if (detail.emptyNoticeTitle === article.title && doc.url === row.url) {
        article.rawMeta = { ...article.rawMeta, emptyNotice: true }
      }
      const body = detail.bodyHtml
      article.bodyParagraphs = body ? extractBodyParagraphs(body) : []
      article.bodyBlocks = body ? extractBodyBlocks(body) : []
      article.excerptParagraphs = body ? extractExcerptParagraphs(body) : []
      article.bodyStatus = body === undefined ? 'unknown_template'
        : isMediaOnly(body) ? 'media_only' : 'ok'
      const links = extractAttachments((body ?? '') + detail.attachmentHtml, doc.url, column.allowedAttachmentHosts)
      article.attachments = links.attachments
      for (const rejected of links.rejected) {
        result.diagnostics.push({ sourceId, columnId, severity: 'warn', kind: 'attachment_rejected',
          url: row.url, message: rejected.reason, evidence: { url: rejected.url } })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker))
  return result
}

const beijing: SourceAdapter = {
  sourceId: 'official-beijing',
  async collectColumn(column, ctx) {
    const { sourceId, columnId, entryUrl } = column
    if (!column.enabled || columnId !== 'policy') throw new Error('北京政策栏目未启用或不匹配')
    const result: AdapterColumnResult = { sourceId, columnId, articles: [], diagnostics: [],
      stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 } }
    const rows = new Map<string, ListRow>()
    const directory = new URL('.', entryUrl).href
    async function readPage(url: string, isEntry = false) {
      const doc = await ctx.fetchHtml(url, { signal: ctx.signal })
      result.stats.pagesFetched++
      const $ = load(doc.html)
      const groups = $('ul.ej_ulList.zcwj')
      if (!groups.length) throw new Error('未识别北京政策列表')
      groups.children('li').each((_, li) => {
        const row = $(li)
        const tagged = row.children('a[istitle][href]')
        const a = (tagged.length ? tagged : row.children('a[href]')).first()
        const detail = pageUrl(doc.url, a.attr('href') ?? '', column, /\/\d{9,22}\/index\.shtml$/i)
        const title = (a.attr('title') || a.text()).trim()
        if (!detail || !title) return
        const key = canonicalizeUrl(detail)
        if (rows.has(key)) return
        const from = row.children('span.from').text().trim()
        const fileNumber = /\d{4}[〕】\]）)]?\s*(?:第\s*)?\d+\s*号/.test(from)
        rows.set(key, { url: detail, title, date: row.children('span.time').text().trim(),
          ...(fileNumber ? { fileNum: from } : { publisher: from }) })
      })
      if (isEntry && !rows.size) throw new Error('北京政策入口未提取到文章')
      const streams = new Map<string, { url: string; page: number }>()
      $('a[tagname],a[onclick]').each((_, node) => {
        const a = $(node)
        if (a.attr('title')?.trim() !== '下一页' && !a.text().trim().startsWith('下一页')) return
        const literal = /^\s*queryArticleByCondition\s*\(\s*this\s*,\s*(['"])([^'"<>\s]+)\1\s*\)\s*;?\s*$/.exec(a.attr('onclick') ?? '')
        const next = pageUrl(doc.url, a.attr('tagname')?.trim() || literal?.[2] || '', column, /\.shtml$/i)
        if (!next || new URL('.', next).href !== directory) return
        const match = /\/([\w-]+)-(\d+)\.shtml$/i.exec(new URL(next).pathname)
        if (match) streams.set(match[1], { url: next, page: Number(match[2]) })
      })
      return streams
    }
    const entryStreams = await readPage(entryUrl, true)
    for (const [stream, second] of [...entryStreams].slice(0, 2)) {
      let next: typeof second | undefined = second
      for (let page = 2; next?.page === page && page <= ctx.maxPages; page++) {
        const url: string = next.url
        try { next = (await readPage(url)).get(stream) }
        catch {
          ctx.signal?.throwIfAborted()
          result.diagnostics.push({ sourceId, columnId, url, severity: 'warn', kind: 'parse_error',
            message: '北京政策分页失败，本路已停止', evidence: { stream, page } })
          break
        }
      }
    }
    return collectDetails(column, ctx, [...rows.values()], result, '北京市住房和城乡建设委员会', $ => ({
      bodyHtml: $('#Zoom').first().html() ?? undefined,
      attachmentHtml: $('.attachments,#attachments,.xilan_fj,.fjlist').toString(),
      publisher: $('meta[name="ContentSource" i]').first().attr('content')?.trim(),
    }))
  },
}
export default beijing
