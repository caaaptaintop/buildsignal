import { load, type CheerioAPI } from 'cheerio'
import type { AdapterColumnResult, CandidateArticle, ColumnDefinition, SourceAdapter } from '../contracts/index.js'
import { extractAttachments } from '../shared/attachments.js'
import { applyPublicationDate, resolvePublicationDate } from '../shared/date.js'
import { extractBodyBlocks, extractBodyParagraphs, extractExcerptParagraphs, isMediaOnly } from '../shared/html.js'
import { auditUrl, canonicalizeUrl, hasAttachmentSuffix, isAllowedUrl, isDownloadPath, resolveAbsoluteUrl } from '../shared/url.js'

interface HtmlColumn {
  sourceId: SourceAdapter['sourceId']
  publisher: string
  rows: string | string[]
  link: string
  date: string
  body: string | string[]
  listPublisher?: string
  upgradeSameHostHttps?: boolean
  stopOnPage404?: boolean
  preferBodyDate?: boolean
  attachmentOnlyNotice?: string
  nextPage: ($: CheerioAPI, page: number, column: ColumnDefinition) => string | undefined
  detail: ($: CheerioAPI) => { title?: string; publisher?: string; bodyDate?: string; extraAttachments: string }
}

function pageAllowed(url: string, column: ColumnDefinition) {
  return isAllowedUrl(url, column.allowedHosts) && !hasAttachmentSuffix(url) && !isDownloadPath(new URL(url))
}

export function agencyField($: CheerioAPI) {
  const cell = $('td,th').filter((_, el) => /^(?:发文机关|发布机关|发布机构|发文机构)\s*[:：]?$/.test($(el).text().trim())).first()
  return cell.next('td').text().trim()
}

export function cleanDateText(value: string): string | undefined {
  const normalized = value.replace(/\s+/g, ' ').trim()
  const match = normalized.match(/^(\d{4}[-年/.]\d{1,2}[-月/.]\d{1,2}日?(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?)/)
  return match?.[1]
}

// HTML 列表型栏目共用分页去重、日期证据与四个详情 worker，各自只描述本站模板。
export function htmlColumn(template: HtmlColumn): SourceAdapter {
  return { sourceId: template.sourceId, async collectColumn(column, ctx) {
    const { sourceId, columnId } = column
    const result: AdapterColumnResult = { sourceId, columnId, articles: [], diagnostics: [],
      stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 } }
    const rows = new Map<string, { url: string; title: string; publisher: string; listDate?: { raw: string; uniquelyBound: boolean } }>()
    const seenPages = new Set<string>()
    let next: string | null = column.entryUrl
    for (let page = 1; next && page <= ctx.maxPages; page++) {
      if (!pageAllowed(next, column) || seenPages.has(canonicalizeUrl(next))) break
      seenPages.add(canonicalizeUrl(next))
      const allow404 = page > 1 && (sourceId === 'official-shanghai' || template.stopOnPage404 === true)
      let doc
      try {
        doc = await ctx.fetchHtml(next, { signal: ctx.signal, allow404 })
      } catch (error) {
        ctx.signal?.throwIfAborted()
        if (allow404 && error instanceof Error && /\b404\b/.test(error.message)) break
        result.diagnostics.push({ sourceId, columnId, kind: 'column_failed', severity: 'error',
          url: auditUrl(next), message: '栏目列表抓取失败', evidence: { page } })
        break
      }
      result.stats.pagesFetched++
      const $ = load(doc.html)
      const before = rows.size
      const rowSelectors = Array.isArray(template.rows) ? template.rows : [template.rows]
      const matchedRows = rowSelectors.map(selector => $(selector)).find(set => set.length > 0) ?? $(rowSelectors[0])
      matchedRows.each((_, el) => {
        const row = $(el)
        const links = row.find(template.link).not('[download]')
        const link = links.first()
        let url = resolveAbsoluteUrl(doc.url, link.attr('href') ?? '')
        if (!url) return
        if ((sourceId === 'official-jiangsu' || template.upgradeSameHostHttps)
          && new URL(url).host === new URL(column.entryUrl).host) {
          url = url.replace(/^http:/, 'https:')
        }
        if (!pageAllowed(url, column)) return
        const key = canonicalizeUrl(url)
        if (rows.has(key)) return
        const dates = row.find(template.date)
        const raw = dates.first().text().trim()
        const publisher = template.listPublisher ? row.find(template.listPublisher).text().trim().replace(/^发布机关\s*[:：]\s*/, '') : ''
        let textTitle = link.attr('title')?.trim()
        if (!textTitle) {
          if (link.find('script,style').length) {
            const copy = link.clone()
            copy.find('script,style').remove()
            textTitle = copy.text().replace(/\s+/g, ' ').trim()
          } else {
            textTitle = link.text().trim()
          }
        }
        rows.set(key, { url, title: textTitle, publisher,
          listDate: raw ? { raw, uniquelyBound: dates.length === 1 && links.length === 1 } : undefined })
      })
      if (page === ctx.maxPages || before === rows.size) break
      next = resolveAbsoluteUrl(doc.url, template.nextPage($, page + 1, column) ?? '')
    }
    result.stats.listItemsFound = rows.size
    const entries = [...rows.values()].filter(row => !ctx.wantDetail || ctx.wantDetail(row.url, row.title))
    let index = 0
    async function worker() {
      while (index < entries.length) {
        const i = index++
        const row = entries[i]
        const dateOptions = { listDate: row.listDate, allowTwoDigitYear: column.allowTwoDigitYear }
        const article: CandidateArticle = { sourceId, columnId, title: row.title, publisher: row.publisher || template.publisher,
          originalUrl: row.url, canonicalUrl: canonicalizeUrl(row.url), ...resolvePublicationDate(dateOptions),
          bodyStatus: 'fetch_failed', attachments: [], excerptParagraphs: [], bodyParagraphs: [] }
        result.articles[i] = article
        let doc
        try {
          doc = await ctx.fetchHtml(row.url, { signal: ctx.signal })
        } catch {
          ctx.signal?.throwIfAborted()
          continue
        }
        result.stats.detailPagesFetched++
        const $ = load(doc.html)
        const detail = template.detail($)
        const metaDate = $('meta[name="PubDate" i]').first().attr('content')?.trim()
        applyPublicationDate(article, resolvePublicationDate({
          ...dateOptions,
          bodyDate: detail.bodyDate?.trim() || undefined,
          metaDate,
        }))
        const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
        article.publisher = detail.publisher || (source && source !== '本站' ? source : article.publisher)
        article.title = detail.title || row.title
        const bodySelectors = Array.isArray(template.body) ? template.body : [template.body]
        const body = bodySelectors.map(selector => $(selector).first()).find(el => el.length > 0) ?? $(bodySelectors[0]).first()
        const fragment = body.html() ?? ''
        article.bodyParagraphs = extractBodyParagraphs(fragment)
        article.bodyBlocks = extractBodyBlocks(fragment)
        article.excerptParagraphs = extractExcerptParagraphs(fragment)
        article.bodyStatus = !body.length ? 'unknown_template' : isMediaOnly(fragment) ? 'media_only' : 'ok'
        const { attachments, rejected } = extractAttachments(fragment + '\n' + detail.extraAttachments, doc.url, column.allowedAttachmentHosts)
        article.attachments = attachments
        if (template.attachmentOnlyNotice && article.bodyStatus === 'ok' && !article.excerptParagraphs.length && article.attachments.length > 0) {
          article.excerptParagraphs = [template.attachmentOnlyNotice]
        }
        for (const item of rejected) result.diagnostics.push({ sourceId, columnId, severity: 'warn', kind: 'attachment_rejected',
          url: auditUrl(row.url), message: item.reason, evidence: { url: item.url } })
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker))
    return result
  } }
}

export default htmlColumn({
  sourceId: 'official-shanghai', publisher: '上海市住房和城乡建设管理委员会',
  rows: '.zzwj-list > li', link: '> a[href]', date: 'p.clearfix > span.col-sm-3',
  listPublisher: 'p.clearfix > span.col-sm-5', body: '#ivs_content',
  nextPage: (_, page, column) => new URL(`index_${page}.html`, column.entryUrl).href,
  detail($) {
    const heading = $('h2#ivs_title').first().clone()
    heading.find('#ivs_date').remove()
    return { title: heading.text().trim().replace(/(?:\s*[（(]\s*\d{4}-\d{1,2}-\d{1,2}\s*[）)]|\s+\d{4}-\d{1,2}-\d{1,2})$/, '').trim(),
      publisher: agencyField($), extraAttachments: $('a.Gover-file0301, a.download0301').toString() }
  },
})
