import type { AdapterColumnResult, SourceAdapter } from '../contracts/index.js'
import { auditUrl, canonicalizeUrl, hasAttachmentSuffix, isAllowedUrl } from '../shared/url.js'
import { collectDetails, type ListRow } from './beijing.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '贵州省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:贵州)?省住(?:房和城乡建设|房城乡建设|建)厅(?:网站)?)$/
// 官网标题与来源常带零宽空格前缀。
const clean = (value: string | undefined) => value?.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim()

const latestDocuments = htmlColumn({
  sourceId: 'official-guizhou',
  publisher: defaultPublisher,
  rows: 'ul.NewsList > li',
  link: 'a[href]',
  date: '> span',
  body: ['.Article_Con #Zoom .TRS_UEDITOR', '.Article_Con #Zoom'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文正文以附件形式发布，请查看附件。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    // 可见的"时间："由内联脚本 pubdata 写入 #Art_date，静态 DOM 里只有脚本字面量。
    const scripts = $('script').map((_, el) => $(el).html() ?? '').get().join('\n')
    const pubdata = scripts.match(/var\s+pubdata\s*=\s*'([^']*)'/)?.[1]
    const wzly = clean(scripts.match(/var\s+wzly\s*=\s*'([^']*)'/)?.[1])
    const source = clean($('meta[name="ContentSource" i]').first().attr('content')) || (wzly && !/^-+$/.test(wzly) ? wzly : '')
    return {
      title: clean($('meta[name="ArticleTitle" i]').first().attr('content')) || clean($('.ArticleTitle').first().text()),
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: pubdata ? cleanDateText(pubdata) : undefined,
      extraAttachments: '',
    }
  },
})

// 规范性文件数据库：页面表格由站内检索 POST /irs/front/list 渲染（公开 JSON，无鉴权），参数取自官网 2022sjk_gfxwjsjk.js。
const searchEndpoint = '/irs/front/list'
const searchBody = (pageNo: number) => JSON.stringify({ tableName: 't_179d1430e47', tenantId: '268', pageNo, pageSize: 10,
  searchFields: [{ fieldName: 'f_202163381596', searchWord: '5997786' }], sorts: [{ sortField: 'save_time', sortOrder: 'DESC' }] })
interface SearchResponse {
  success?: boolean
  data?: { list?: Array<{ doc_pub_url?: string; f_202163974476?: string; save_time?: string; f_202163687088?: string }>; pager?: { pageCount?: number } }
}

async function collectNormative(column: Parameters<SourceAdapter['collectColumn']>[0], ctx: Parameters<SourceAdapter['collectColumn']>[1]) {
  const { sourceId, columnId } = column
  const result: AdapterColumnResult = { sourceId, columnId, articles: [], diagnostics: [],
    stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 } }
  const endpoint = new URL(searchEndpoint, column.entryUrl).href
  const rows = new Map<string, ListRow>()
  for (let page = 1; page <= ctx.maxPages; page++) {
    let data: SearchResponse
    try {
      data = (await ctx.fetchJson<SearchResponse>(endpoint, { method: 'POST', body: searchBody(page), signal: ctx.signal,
        headers: { 'Content-Type': 'application/json;charset=UTF-8', Referer: column.entryUrl } })).data
      if (!data?.success || !Array.isArray(data.data?.list)) throw new Error('检索接口返回异常')
    } catch {
      ctx.signal?.throwIfAborted()
      result.diagnostics.push({ sourceId, columnId, kind: 'column_failed', severity: 'error',
        url: auditUrl(endpoint), message: '栏目列表抓取失败', evidence: { page } })
      break
    }
    result.stats.pagesFetched++
    for (const item of data.data!.list!) {
      const url = item.doc_pub_url?.replace(/^http:/, 'https:')
      const title = clean(item.f_202163974476)
      if (!url || !title || !isAllowedUrl(url, column.allowedHosts) || hasAttachmentSuffix(url)) continue
      const key = canonicalizeUrl(url)
      if (!rows.has(key)) rows.set(key, { url, title, date: item.save_time ?? '', fileNum: clean(item.f_202163687088) })
    }
    if (page >= (data.data!.pager?.pageCount ?? 0)) break
  }
  return collectDetails(column, ctx, [...rows.values()], result, defaultPublisher, $ => {
    const source = clean($('meta[name="ContentSource" i]').first().attr('content'))
    const body = $('#Zoom').first()
    return {
      // 数据库详情页无 pubdata，"成文日期"(#PUBDATE) 不是发布日期，日期以 meta PubDate 与列表 save_time 为准。
      bodyHtml: body.length ? body.html() ?? '' : undefined,
      attachmentHtml: '',
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
    }
  })
}

export default {
  sourceId: 'official-guizhou',
  collectColumn: (column, ctx) => column.columnId === 'normative-database' ? collectNormative(column, ctx) : latestDocuments.collectColumn(column, ctx),
} satisfies SourceAdapter
