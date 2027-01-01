import { load, type CheerioAPI } from 'cheerio'
import type { AdapterColumnResult, AdapterContext, CandidateArticle, ColumnDefinition, SourceAdapter, SourceId } from '../contracts/index.js'
import { extractAttachments } from '../shared/attachments.js'
import { applyPublicationDate, resolvePublicationDate } from '../shared/date.js'
import { extractBodyBlocks, extractBodyParagraphs, extractExcerptParagraphs, isMediaOnly } from '../shared/html.js'
import { auditUrl, canonicalizeUrl, hasAttachmentSuffix, isAllowedUrl, isDownloadPath, resolveAbsoluteUrl } from '../shared/url.js'

const unitPath = '/api-gateway/jpaas-publish-server/front/page/build/unit'
const defaultAttachmentOnlyNotice = '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。'

export interface ZjListRow {
  url: string
  title: string
  listDate?: string
}

export interface ZjDetailExtract {
  title?: string
  publisher?: string
  bodyDate?: string
  extraAttachments?: string
}

export interface ZjJpaasConfig {
  sourceId: SourceId
  publisher: string
  body: string | string[]
  defaultPageSize?: number
  attachmentOnlyNotice?: string
  parseList: ($: CheerioAPI, column: ColumnDefinition) => ZjListRow[]
  detail: ($: CheerioAPI) => ZjDetailExtract
}

interface JpaasResponse {
  code?: string | number
  data?: { html?: string }
}

function pageAllowed(url: string, column: ColumnDefinition) {
  return isAllowedUrl(url, column.allowedHosts) && !hasAttachmentSuffix(url) && !isDownloadPath(new URL(url))
}

export function extractUnitUrl(html: string, entryUrl: string): URL {
  const $ = load(html)
  const query = $('script[url$="/front/page/build/unit"][querydata]').first().attr('querydata')
  if (!query) throw new Error('栏目入口缺少 JPaas queryData')
  const params = JSON.parse(query.replace(/'/g, '"')) as Record<string, unknown>
  const url = new URL(unitPath, entryUrl)
  for (const key of ['parseType', 'webId', 'tplSetId', 'pageType', 'tagId', 'pageId']) {
    const value = params?.[key]
    if (typeof value !== 'string' || !value.trim()) throw new Error('栏目入口缺少 JPaas 参数 ' + key)
    url.searchParams.set(key, value)
  }
  if ('editType' in params) url.searchParams.set('editType', String(params.editType))
  return url
}

export function extractLabeledDate(text: string, labels: RegExp): string | undefined {
  const normalized = text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  const match = normalized.match(new RegExp(
    `(?:${labels.source})\\s*[:：]\\s*(\\d{4}[-年/.]\\d{1,2}[-月/.]\\d{1,2}日?(?:[ T]\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?)?)`,
  ))
  return match?.[1]
}

export function extractLabeledText(text: string, labels: RegExp): string | undefined {
  const normalized = text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  const match = normalized.match(new RegExp(
    `(?:${labels.source})\\s*[:：]\\s*([^\\s|｜【】\\[\\]]+(?:\\s+[^\\s|｜【】\\[\\]]+)*)`,
  ))
  if (!match?.[1]) return undefined
  return match[1].replace(/\s+(?:发布日期|发布时间|作者|访问次数|浏览次数|浏览量|创建人|字号|日期|时间).*$/, '').trim() || undefined
}

async function readDetail(
  item: ZjListRow,
  config: ZjJpaasConfig,
  column: ColumnDefinition,
  ctx: AdapterContext,
  result: AdapterColumnResult,
): Promise<CandidateArticle> {
  const dateOptions = { listDate: item.listDate, allowTwoDigitYear: column.allowTwoDigitYear }
  const article: CandidateArticle = {
    sourceId: column.sourceId,
    columnId: column.columnId,
    title: item.title,
    publisher: config.publisher,
    originalUrl: item.url,
    canonicalUrl: canonicalizeUrl(item.url),
    ...resolvePublicationDate(dateOptions),
    excerptParagraphs: [],
    bodyParagraphs: [],
    bodyStatus: 'fetch_failed',
    attachments: [],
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
  const detail = config.detail($)

  // 共用日期规则：正文可见发布日期优先；列表与可见发文日期一致时忽略相冲突的 CMS 元日期。
  const metaDate = $('meta[name="PubDate" i]').first().attr('content')?.trim()
  applyPublicationDate(article, resolvePublicationDate({
    ...dateOptions,
    bodyDate: detail.bodyDate?.trim() || undefined,
    metaDate,
  }))

  const metaSource = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
  article.publisher = detail.publisher || (metaSource && metaSource !== '本站' && metaSource !== '本网' ? metaSource : config.publisher)
  // 浙江政务云 meta[name="ArticleTitle"] 常截断长标题，优先使用详情正文标题与列表完整标题。
  article.title = detail.title || item.title || $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || ''

  const bodySelectors = Array.isArray(config.body) ? config.body : [config.body]
  const body = bodySelectors.map(selector => $(selector).first()).find(el => el.length > 0) ?? $(bodySelectors[0]).first()
  const fragment = body.html() ?? ''
  article.bodyParagraphs = extractBodyParagraphs(fragment)
  article.bodyBlocks = extractBodyBlocks(fragment)
  article.excerptParagraphs = extractExcerptParagraphs(fragment)
  article.bodyStatus = !body.length ? 'unknown_template' : isMediaOnly(fragment) ? 'media_only' : 'ok'

  const { attachments, rejected } = extractAttachments(
    fragment + '\n' + (detail.extraAttachments ?? ''),
    doc.url,
    column.allowedAttachmentHosts,
  )
  article.attachments = attachments
  const notice = config.attachmentOnlyNotice ?? defaultAttachmentOnlyNotice
  if (notice && body.length > 0 && !article.excerptParagraphs.length && article.attachments.length > 0) {
    article.excerptParagraphs = [notice]
    article.bodyStatus = 'ok'
  }
  for (const link of rejected) {
    result.diagnostics.push({
      sourceId: column.sourceId,
      columnId: column.columnId,
      severity: 'warn',
      kind: 'attachment_rejected',
      url: auditUrl(item.url),
      message: link.reason,
      evidence: { url: link.url },
    })
  }
  return article
}

// 浙江政务云 JPaas 栏目统一适配器：入口页提 queryData，GET unit 接口拿 data.html，翻页去 editType 传 paramJson。
export function zjJpaasColumn(config: ZjJpaasConfig): SourceAdapter {
  return {
    sourceId: config.sourceId,
    async collectColumn(column, ctx) {
      const result: AdapterColumnResult = {
        sourceId: column.sourceId,
        columnId: column.columnId,
        articles: [],
        diagnostics: [],
        stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 },
      }
      const entry = await ctx.fetchHtml(column.entryUrl, { signal: ctx.signal })
      const endpoint = extractUnitUrl(entry.html, column.entryUrl)
      const unique = new Map<string, ZjListRow>()
      let pageSize = config.defaultPageSize ?? 15

      for (let page = 1; page <= ctx.maxPages; page++) {
        if (page > 1) {
          endpoint.searchParams.delete('editType')
          endpoint.searchParams.set('paramJson', JSON.stringify({ pageNo: page, pageSize }))
        }
        let data: JpaasResponse
        try {
          ;({data} = await ctx.fetchJson<JpaasResponse>(endpoint.href, {
            headers: { Referer: column.entryUrl }, signal: ctx.signal,
          }))
        } catch (error) {
          if (!result.stats.pagesFetched || ctx.signal?.aborted) throw error
          result.stats.listItemsFound = unique.size
          result.diagnostics.push({sourceId:column.sourceId,columnId:column.columnId,severity:'error',
            kind:'column_failed',message:'后续分页失败',evidence:{page}})
          return result
        }
        if (String(data?.code) !== '200' || typeof data?.data?.html !== 'string') {
          throw new Error('JPaas 业务码或列表响应格式异常，第 ' + page + ' 页')
        }
        result.stats.pagesFetched++
        if (!data.data.html.trim()) {
          if (page === 1) throw new Error('JPaas 首页缺少列表 HTML')
          break
        }
        const $ = load(data.data.html)
        const rows = config.parseList($, column)
        if (page === 1 && rows.length > 0 && !config.defaultPageSize) {
          pageSize = rows.length
        }
        const previous = unique.size
        const entryHost = new URL(column.entryUrl).host
        for (const row of rows) {
          let url = resolveAbsoluteUrl(column.entryUrl, row.url)
          if (!url || !pageAllowed(url, column)) continue
          if (new URL(url).host === entryHost) url = url.replace(/^http:/, 'https:')
          const key = canonicalizeUrl(url)
          if (!unique.has(key)) unique.set(key, { ...row, url })
        }
        if (unique.size === previous) break
      }

      result.stats.listItemsFound = unique.size
      const entries = [...unique.values()].filter(row => !ctx.wantDetail || ctx.wantDetail(row.url, row.title)).entries()
      async function worker() {
        for (const [i, item] of entries) {
          result.articles[i] = await readDetail(item, config, column, ctx, result)
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, unique.size) }, worker))
      return result
    },
  }
}
