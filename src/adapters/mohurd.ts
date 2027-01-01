import { load } from 'cheerio'
import type { AdapterColumnResult, AdapterContext, CandidateArticle, ColumnDefinition, SourceAdapter } from '../contracts/index.js'
import { extractAttachments } from '../shared/attachments.js'
import { normalizePublicationDate, resolvePublicationDate } from '../shared/date.js'
import { extractBodyBlocks, extractBodyParagraphs, extractExcerptParagraphs, isMediaOnly } from '../shared/html.js'
import { auditUrl, canonicalizeUrl, hasAttachmentSuffix, isAllowedUrl, isDownloadPath, resolveAbsoluteUrl } from '../shared/url.js'

const unitPath = '/api-gateway/jpaas-publish-server/front/page/build/unit'
const defaultPublisher = '住房和城乡建设部'

function unitUrl(html: string, entryUrl: string) {
  const $ = load(html)
  const query = $('script[url$="/front/page/build/unit"][querydata]').first().attr('querydata')
  if (!query) throw new Error('栏目入口缺少 JPaas queryData')
  // 官网在 HTML 属性中使用单引号包裹静态键值。
  const params = JSON.parse(query.replace(/'/g, '"'))
  const url = new URL(unitPath, entryUrl)
  for (const key of ['parseType', 'webId', 'tplSetId', 'pageType', 'tagId', 'pageId']) {
    if (typeof params?.[key] !== 'string' || !params[key].trim()) throw new Error('栏目入口缺少 JPaas 参数 ' + key)
    url.searchParams.set(key, params[key])
  }
  if ('editType' in params) url.searchParams.set('editType', String(params.editType))
  return url
}

interface ListItem {
  url: string
  title: string
  listDate?: string
  deadline?: string
}

function parseRows(html: string, column: ColumnDefinition) {
  const $ = load(html)
  const consultation = column.columnId === 'consultations'
  const selector = consultation ? 'li.long-deta > a[href]' : 'li.date a.fl[href]'
  return $('.page-content > ul > ' + selector).toArray().map(el => {
    const a = $(el)
    const title = a.attr('title')?.trim() || (consultation ? a.find('.title-info') : a).text().trim()
    const date = (consultation ? a.find('.date-info') : a.closest('li').find('span.date-info')).first().text().trim()
    const url = resolveAbsoluteUrl(column.entryUrl, a.attr('href')!)
    return { title, url, ...(consultation ? { deadline: date.replace(/^截止日期[\s:：]*/, '') } : { listDate: date }) }
  })
}

async function readDetail(item: ListItem, column: ColumnDefinition, ctx: AdapterContext, result: AdapterColumnResult) {
  const article: CandidateArticle = {
    sourceId: column.sourceId, columnId: column.columnId, originalUrl: item.url, title: item.title,
    publisher: defaultPublisher, ...resolvePublicationDate({ listDate: item.listDate }),
    excerptParagraphs: [], bodyParagraphs: [], bodyStatus: 'fetch_failed', attachments: [],
    ...(item.deadline ? { rawMeta: { deadline: item.deadline } } : {}),
  }
  let doc
  try {
    doc = await ctx.fetchHtml(item.url, { headers: { Referer: column.entryUrl }, signal: ctx.signal })
  } catch {
    ctx.signal?.throwIfAborted()
    return article
  }
  result.stats.detailPagesFetched++
  const $ = load(doc.html)
  const info = $('.editorContent-info > span.info').filter((_, el) => !$(el).closest('[hidden], [aria-hidden="true"]').length)
    .map((_, el) => $(el).text().trim()).get()
  const source = info.find(text => /^来源\s*[:：]/.test(text))?.replace(/^来源\s*[:：]\s*/, '')
  const issuer = $('.centralInfo-box li > .title').filter((_, el) => /^发文单位\s*[:：]?$/.test($(el).text().trim()))
    .first().next('.text').text().trim()
  article.publisher = issuer || source || $('meta[name="ContentSource"]').attr('content')?.trim() || defaultPublisher
  article.title = $('.editorContent-title').first().text().trim() || $('.content-title .title-text').first().text().trim()
    || $('h1').first().text().trim() || item.title
  const metaDate = $('meta[name="PubDate"]').attr('content')
  const bodyDate = info.find(text => /^发布时间\s*[:：]\s*\S/.test(text))
  Object.assign(article, resolvePublicationDate({ detailDate: bodyDate || metaDate?.trim(),
    detailSource: bodyDate ? 'detail_body' : 'detail_meta', listDate: item.listDate }))
  if (bodyDate && metaDate?.trim() && normalizePublicationDate(bodyDate) !== normalizePublicationDate(metaDate)) {
    article.rawMeta = { ...article.rawMeta, metaPubDate: metaDate }
  }

  const body = $('.editorContent-box > .editor-content').first()
  const fragment = body.html() ?? ''
  article.bodyParagraphs = extractBodyParagraphs(fragment)
  article.bodyBlocks = extractBodyBlocks(fragment)
  article.excerptParagraphs = extractExcerptParagraphs(fragment)
  article.bodyStatus = !body.length ? 'unknown_template' :
    isMediaOnly(fragment) ? 'media_only' : 'ok'
  const html = fragment + body.siblings('.editorContent-download').toString()
  const { attachments, rejected } = extractAttachments(html, doc.url, column.allowedAttachmentHosts)
  article.attachments = attachments
  for (const link of rejected) {
    result.diagnostics.push({ sourceId: column.sourceId, columnId: column.columnId, severity: 'warn',
      kind: 'attachment_rejected', url: auditUrl(item.url), message: link.reason, evidence: { url: link.url } })
  }
  return article
}

const adapter: SourceAdapter = {
  sourceId: 'official-mohurd',
  async collectColumn(column, ctx) {
    const entry = await ctx.fetchHtml(column.entryUrl, { signal: ctx.signal })
    const endpoint = unitUrl(entry.html, column.entryUrl)
    const result: AdapterColumnResult = { sourceId: column.sourceId, columnId: column.columnId,
      articles: [], diagnostics: [], stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 } }
    const unique = new Map<string, ListItem>()
    for (let page = 1; page <= ctx.maxPages; page++) {
      if (page > 1) {
        endpoint.searchParams.delete('editType')
        endpoint.searchParams.set('paramJson', JSON.stringify({ pageNo: page, pageSize: 20 }))
      }
      const { data } = await ctx.fetchJson<{ code?: string; data?: { html?: string } }>(endpoint.href,
        { headers: { Referer: column.entryUrl }, signal: ctx.signal })
      if (data?.code !== '200' || typeof data.data?.html !== 'string') {
        throw new Error('JPaas 业务码或列表响应格式异常，第 ' + page + ' 页')
      }
      result.stats.pagesFetched++
      if (!data.data.html.trim()) {
        if (page === 1) throw new Error('JPaas 首页缺少列表 HTML')
        break
      }
      const rows = parseRows(data.data.html, column)
      const previous = unique.size
      for (const row of rows) {
        const url = row.url
        if (!url || !isAllowedUrl(url, column.allowedHosts) || hasAttachmentSuffix(url) || isDownloadPath(new URL(url))) {
          result.diagnostics.push({ sourceId: column.sourceId, columnId: column.columnId, severity: 'warn',
            kind: 'parse_error', url: auditUrl(url ?? ''), message: '列表链接不是允许的原文地址',
            evidence: { knownVideo: column.columnId === 'news' && 'listDate' in row && row.listDate === '2026-12-11' &&
              row.title === '《新闻1+1》20261203人工智能+城市治理，涌现哪些新机遇？' &&
              url === 'https://tv.cctv.com/2026/12/03/VIDEk8lT4C6WMiIRLBZDI1hl261203.shtml?spm=C53156045404.PIxDNolGigyV.0.0' } })
          continue
        }
        const key = canonicalizeUrl(url)
        if (!unique.has(key)) unique.set(key, { ...row, url })
      }
      if (unique.size === previous) break
    }
    result.stats.listItemsFound = unique.size
    const items = [...unique.values()].filter(row => !ctx.wantDetail || ctx.wantDetail(row.url, row.title)).entries()
    async function worker() {
      for (const [i, item] of items) result.articles[i] = await readDetail(item, column, ctx, result)
    }
    await Promise.all(Array.from({ length: Math.min(4, unique.size) }, worker))
    return result
  },
}

export default adapter
