import { load } from 'cheerio'
import type { AdapterColumnResult, SourceAdapter } from '../contracts/index.js'
import { auditUrl } from '../shared/url.js'
import { collectDetails, pageUrl, type ListRow } from './beijing.js'
import { cleanDateText } from './shanghai.js'

// 广西住建厅 HTTPS 因 SNI 报错不通，用户授权仅本精确域名走 http://；静态 TRS 列表，翻页为 index_N.shtml。
const defaultPublisher = '广西壮族自治区住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:广西(?:壮族自治区)?|自治区)?住房(?:和)?城乡建设厅)$/
const columnIds = new Set(['department-news', 'documents'])
export const gapMs = { value: 2000 }
export const isHousingAgency = (value: string) => /住房(?:和)?城乡建设|住建/.test(value)

// 同域名请求全进程串行，相邻请求间隔 ≥2 秒（跨栏目也生效）。
let last: Promise<void> = Promise.resolve()
function polite(fetch: (url: string) => Promise<{ url: string; html: string }>) {
  return (url: string) => {
    const turn = last.then(() => fetch(url))
    last = turn.then(() => {}, () => {}).then(() => new Promise(resolve => setTimeout(resolve, gapMs.value)))
    return turn
  }
}

const guangxi: SourceAdapter = {
  sourceId: 'official-guangxi',
  async collectColumn(column, ctx) {
    const { sourceId, columnId, entryUrl } = column
    if (!columnIds.has(columnId)) throw new Error('广西栏目未适配: ' + columnId)
    const result: AdapterColumnResult = { sourceId, columnId, articles: [], diagnostics: [],
      stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 } }
    const get = polite(url => ctx.fetchHtml(url, { signal: ctx.signal }))
    const detailPath = new RegExp('^' + new URL(entryUrl).pathname.replace(/\/$/, '') + '/t\\d+\\.shtml$')
    const rows: ListRow[] = []
    const seen = new Set<string>()
    let totalPages = 1
    for (let page = 1; page <= Math.min(ctx.maxPages, totalPages); page++) {
      const url = page === 1 ? entryUrl : new URL(`index_${page - 1}.shtml`, entryUrl).href
      let $
      try { $ = load((await get(url)).html) }
      catch {
        ctx.signal?.throwIfAborted()
        result.diagnostics.push({ sourceId, columnId, kind: 'column_failed', severity: 'error',
          url: auditUrl(url), message: '栏目列表抓取失败', evidence: { page } })
        break
      }
      result.stats.pagesFetched++
      totalPages = Number($('script').text().match(/createPageHTML\((\d+)\s*,/)?.[1] ?? 1)
      const items = $('#morelist ul.more-list > li')
      if (!items.length) {
        result.diagnostics.push({ sourceId, columnId, kind: 'unknown_template', severity: 'error',
          url: auditUrl(url), message: '未识别广西列表模板', evidence: { page } })
        break
      }
      items.each((_, li) => {
        const link = $(li).children('a[href]').first()
        const href = pageUrl(url, link.attr('href') ?? '', column, detailPath)
        if (!href || seen.has(href)) return
        seen.add(href)
        rows.push({ url: href, title: (link.attr('title') || link.text()).replace(/\s+/g, ' ').trim(),
          date: $(li).children('span').first().text().replace(/[（()）\s]/g, '') })
      })
    }
    await collectDetails(column, { ...ctx, fetchHtml: url => get(url) }, rows, result, defaultPublisher, $ => {
      const body = $('.article-con .TRS_UEDITOR').first()
      const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim() ?? ''
      return {
        bodyHtml: body.length ? body.html() ?? '' : undefined,
        attachmentHtml: $('#article-file').first().html() ?? '',
        publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
        bodyDate: cleanDateText($('.article-inf-left').first().text()),
      }
    })
    // 本厅动态含媒体转载（如“广西发布”、市融媒体中心）：来源非住建系统一律不入库；详情抓取失败的保留给入库层按 fetch_failed 处理。
    result.articles = result.articles.filter(a => a.bodyStatus === 'fetch_failed' || isHousingAgency(a.publisher))
    return result
  },
}

export default guangxi
