import type { AdapterColumnResult, SourceAdapter } from '../contracts/index.js'
import { jilinListEndpoint } from '../shared/http.js'
import { auditUrl } from '../shared/url.js'
import { collectDetails, pageUrl, type ListRow } from './beijing.js'
import { agencyField, cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '吉林省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:吉林)?省住(?:房和城乡建设|房城乡建设|建)厅)$/

const notices = htmlColumn({
  sourceId: 'official-jilin',
  publisher: defaultPublisher,
  rows: 'ul.currency_ul > li',
  link: 'a[href]',
  date: '> span',
  body: ['#detailCnt .TRS_UEDITOR', '#detailCnt'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const info = $('.l_text').first()
    const dateSpan = info.children('span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
      .find(text => /^发布时间\s*[:：]/.test(text))
    // 来源由内联脚本 laiyuan 变量给出，为空时页面显示厅全称。
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
      || info.find('script').first().html()?.match(/laiyuan\s*=\s*"([^"]*)"/)?.[1]?.trim() || ''
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim(),
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: dateSpan ? cleanDateText(dateSpan.replace(/^发布时间\s*[:：]\s*/, '')) : undefined,
      extraAttachments: $('dl.annex').first().html() ?? '',
    }
  },
})

// 信息公开平台列表由页面脚本 govinfo_common20210806.js 以 JSONP 加载，参数与浏览器表单序列化一致；lb/channelId 取自页面内联脚本。
const channelId = '139891'
const pageSize = 16
const listGapMs = 2000
const detailGapMs = 1000
const detailPath = /^\/zcbm\/fgw_98022\/xxgkmlqy\/\d{6}\/t\d{8}_\d+\.html$/
// 平台按 lb 汇总的条目带 tip.publisher；只收厅本级（含“住房城乡建设厅”简称），其余机构或缺失一律不入库。
export const isOwnPublisher = (value: unknown) =>
  typeof value === 'string' && /^吉林省住房(?:和城乡建设|城乡建设)厅$/.test(value.trim())

interface JsonpRow { puburl?: string; title?: string; tip?: { dates?: string; publisher?: string; title?: string; filenum?: string } }

export function listUrl(page: number) {
  return jilinListEndpoint + '?' + new URLSearchParams({ page: String(page), lb: channelId, sword: '', searchColumn: 'biaoti',
    searchYear: 'all', pubURL: 'http://xxgk.jl.gov.cn/', SType: '1', searchColumnYear: 'all', channelId, callback: 'result' })
}

const disclosure: SourceAdapter['collectColumn'] = async (column, ctx) => {
  const { sourceId, columnId } = column
  const result: AdapterColumnResult = { sourceId, columnId, articles: [], diagnostics: [],
    stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 } }
  const rows: ListRow[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= ctx.maxPages; page++) {
    if (page > 1) await new Promise(resolve => setTimeout(resolve, listGapMs))
    const url = listUrl(page)
    let data: { num?: number; data?: JsonpRow[] }
    try {
      // 与浏览器 <script> 加载等价：Accept */*，Referer 为跨站默认策略下的来源站点。
      const doc = await ctx.fetchHtml(url, { list: true, signal: ctx.signal, headers: { Accept: '*/*', Referer: 'https://xxgk.jl.gov.cn/' } })
      const body = doc.html.trim().match(/^result\(([\s\S]*)\)\s*;?$/)?.[1]
      if (!body) throw new Error('非 JSONP 响应')
      data = JSON.parse(body)
      if (!Array.isArray(data.data)) throw new Error('缺少 data 数组')
    } catch (error) {
      ctx.signal?.throwIfAborted()
      result.diagnostics.push({ sourceId, columnId, kind: 'column_failed', severity: 'error',
        url: auditUrl(url), message: '信息公开列表抓取或解析失败', evidence: { page } })
      break
    }
    result.stats.pagesFetched++
    for (const item of data.data!) {
      if (!isOwnPublisher(item.tip?.publisher)) continue
      const https = pageUrl(url, (item.puburl ?? '').replace(/^http:/i, 'https:'), column, detailPath)
      if (!https || seen.has(https)) continue
      seen.add(https)
      rows.push({ url: https, title: (item.tip?.title || item.title || '').trim(), date: item.tip?.dates ?? '',
        publisher: defaultPublisher, ...(item.tip?.filenum ? { fileNum: item.tip.filenum } : {}) })
    }
    if (!data.data!.length || page >= Math.ceil((data.num ?? 0) / pageSize)) break
  }
  // 平台并发 4 路时连接常被重置：详情串行、间隔 1 秒。
  let last = Promise.resolve()
  const fetchHtml: typeof ctx.fetchHtml = (url, options) => {
    const turn = last.then(() => ctx.fetchHtml(url, options))
    last = turn.then(() => {}, () => {}).then(() => new Promise(resolve => setTimeout(resolve, detailGapMs)))
    return turn
  }
  return collectDetails(column, { ...ctx, fetchHtml }, rows, result, defaultPublisher, $ => {
    const body = $('.contents_div').first()
    const date = $('td').filter((_, el) => /^发布日期\s*[:：]$/.test($(el).text().trim())).first().next('td').text()
    return {
      bodyHtml: body.length ? body.html() ?? '' : undefined,
      // 仅取正文下方附件区；页头“pdf/word下载”是平台转换件，不作附件。
      attachmentHtml: $('.wjfj-1026').first().html() ?? '',
      publisher: agencyField($) || undefined,
      bodyDate: cleanDateText(date),
    }
  })
}

const jilin: SourceAdapter = {
  sourceId: 'official-jilin',
  collectColumn(column, ctx) {
    if (column.columnId === 'public-notices') return notices.collectColumn(column, ctx)
    if (column.columnId === 'disclosure') return disclosure(column, ctx)
    throw new Error('吉林栏目未适配: ' + column.columnId)
  },
}

export default jilin
