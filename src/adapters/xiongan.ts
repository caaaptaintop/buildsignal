import type { AdapterColumnResult, SourceAdapter } from '../contracts/index.js'
import { auditUrl } from '../shared/url.js'
import { collectDetails, pageUrl, type ListRow } from './beijing.js'
import { keepOwnPublishers, politeContext } from './polite.js'
import { cleanDateText } from './shanghai.js'

const defaultPublisher = '河北雄安新区建设和交通管理局'
// 新区综合库按来源逐条过滤：只认住建系统机构（建交局及其质量检测中心、住房管理中心）。
// “政通雄安”“雄安公积金”等媒体号名称不是机构字段，无法判定，不入库。
export const isOwnPublisher = (value: string) =>
  /^(?:河北)?雄安新区(?:建设和交通管理局|住房管理中心|建设工程质量安全检测服务中心)$/.test(value.trim())
// 建交局同时主管交通：纯交通运输/轨道/人防事项不属住建，按标题排除。
export const isTransportOnly = (title: string) =>
  /出租汽车|网络预约|轨道|快线|客运|船舶|船员|租赁自行车|断交|交通管制|防空警报|公交|道路运输/.test(title)
  && !(/政策|办法|实施意见|指导意见|规划|方案|规定|管理办法|改革|行动计划|工作指引|条例/.test(title) && !/公告|通告|公示|线路通告|招考|招聘/.test(title))

// 栏目页 .page-list 由 dw_es5_2021.js 的 Xhwpage 从同站 ds_<datasource>.json 一次取全量、每页 18 条切片展示。
const pageSize = 18
const detailPath = /^\/\d{8}\/[0-9a-f]{32}\/c\.html$/

interface DsItem { publishUrl?: string; showTitle?: string; title?: string; publishTime?: string; sourceText?: string; contentType?: string }

const adapter: SourceAdapter = {
  sourceId: 'official-xiongan',
  async collectColumn(column, rawCtx) {
    const { sourceId, columnId } = column
    if (columnId === 'disclosure') throw new Error('雄安 disclosure 栏目未启用')
    const ctx = politeContext(rawCtx)
    const result: AdapterColumnResult = { sourceId, columnId, articles: [], diagnostics: [],
      stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 } }
    let items: DsItem[]
    let dsUrl = column.entryUrl
    try {
      const page = await ctx.fetchHtml(column.entryUrl, { signal: ctx.signal })
      const id = page.html.match(/class="page-list"[^>]*data="datasource:([0-9a-f]{32})"/)?.[1]
      if (!id) throw new Error('栏目页缺少数据源')
      dsUrl = new URL(`/ds_${id}.json`, column.entryUrl).href
      const { data } = await ctx.fetchJson<{ datasource?: DsItem[] }>(dsUrl, { signal: ctx.signal, headers: { Referer: column.entryUrl } })
      if (!Array.isArray(data?.datasource)) throw new Error('数据源格式异常')
      items = data.datasource
    } catch {
      ctx.signal?.throwIfAborted()
      result.diagnostics.push({ sourceId, columnId, kind: 'column_failed', severity: 'error',
        url: auditUrl(dsUrl), message: '雄安栏目列表抓取或解析失败' })
      return result
    }
    result.stats.pagesFetched = Math.min(ctx.maxPages, Math.ceil(items.length / pageSize))
    const rows: ListRow[] = []
    const listSource = new Map<string, string>()
    // 接口一次给全量：先筛本机构再截取，否则其他部门连发时前 18 条可能一篇住建都没有，会被误判为空栏。
    for (const item of items) {
      if (rows.length >= ctx.maxPages * pageSize) break
      const title = (item.showTitle || item.title || '').replace(/<[^>]*>/g, '').trim()
      const source = item.sourceText?.trim() ?? ''
      if (item.contentType === 'Link' || !isOwnPublisher(source) || isTransportOnly(title)) continue
      const url = pageUrl(column.entryUrl, item.publishUrl ?? '', column, detailPath)
      if (!url || listSource.has(url)) continue
      listSource.set(url, source)
      rows.push({ url, title, date: item.publishTime ?? '' })
    }
    // 默认机构留空：详情缺“来源”即无法判定，由 keepOwnPublishers 排除。
    await collectDetails(column, ctx, rows, result, '', $ => ({
      bodyHtml: $('#detailContent').first().html() ?? undefined,
      attachmentHtml: '',
      publisher: $('#source').first().text().trim() || undefined,
      bodyDate: cleanDateText($('.h-time').first().text()),
    }))
    for (const article of result.articles) {
      if (article.bodyStatus === 'fetch_failed') article.publisher = listSource.get(article.originalUrl) ?? ''
      article.title = article.title.replace(/\s+/g, ' ')
    }
    keepOwnPublishers(result, isOwnPublisher, defaultPublisher)
    return result
  },
}

export default adapter
