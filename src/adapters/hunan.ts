import { load } from 'cheerio'
import type { SourceAdapter } from '../contracts/index.js'
import { hunanNoticesSearchUrl } from '../shared/http.js'
import { columnGap, keepOwnPublishers, politeContext } from './polite.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '湖南省住房和城乡建设厅'
// 来源取详情 meta ContentSource（与页尾 docSource 一致）；厅本级与“厅xx处”归并为厅。
// 住建部转发件、媒体转载、其他机构、来源缺失一律不入库。
const ownDivision = /^(?:(?:湖南)?省住房(?:和|与)?城乡建设厅|厅[^网报]+(?:处|局|委|室|办|队|会))/
export const isOwnPublisher = (value: string) => value === defaultPublisher

const noticesPageSize = 20
export function normalizeNoticesItemUrl(rawUrl: string, entryUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  try {
    const url = new URL(trimmed, entryUrl)
    // 仅清理路径里的 /<site>/xhtml/ 段并保留分隔斜杠，不触碰协议、主机或查询串。
    url.pathname = url.pathname.replace(/\/[A-Za-z]+\/xhtml\/+/g, '/')
    return url.href
  } catch {
    return null
  }
}

export function noticesQueryBody(page: number) {
  return new URLSearchParams({
    'datas[0][key]': 'status',
    'datas[0][value]': '4',
    'datas[0][join]': 'and',
    'datas[0][queryType]': 'term',
    'datas[1][key]': 'publishedTime',
    'datas[1][sort]': 'true',
    'datas[1][order]': 'desc',
    'datas[1][queryType]': 'term',
    page: String(page),
    _pageSize: String(noticesPageSize),
    _isAgg: 'true',
  })
}

interface HunanSearchPage {
  data?: {
    total?: number
    results?: Array<{ title?: unknown; url?: unknown; publishedTimeStr?: unknown }>
  }
}

// 政策解读、建设要闻为静态 TRS 列表（createPageHTML 分页：第 N 页 index_N.html）；
// 通知公告列表经授权精确 HTTPS POST 接口加载 JSON 后转同构表格交由 htmlColumn 处理，详情与附件仍严限 zjt.hunan.gov.cn。
const inner = htmlColumn({
  sourceId: 'official-hunan',
  publisher: '',
  rows: ['.rt_comm table.table tbody > tr', '.con-right .list ul > li'],
  link: 'a[href]',
  date: 'td:nth-child(3), span.date',
  body: '.main_content .main_con_zw',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage($, page, column) {
    if (column.columnId === 'notices') {
      return $('meta[name="hasNext"]').attr('content') === '1' ? new URL(`?page=${page}`, column.entryUrl).href : undefined
    }
    return new URL(`index_${page}.html`, column.entryUrl).href
  },
  detail($) {
    const source = ($('meta[name="ContentSource" i]').first().attr('content') ?? '').replace(/\s+/g, '')
    // 通知公告与政策解读页显示“发文日期：”，建设要闻页显示“时间：”。
    const fields = $('.xxgk_top_frame li, .main_con_ftit p').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const date = fields.find(text => /^(?:发文日期|时间)\s*[:：]/.test(text))?.replace(/^(?:发文日期|时间)\s*[:：]\s*/, '') ?? ''
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || $('.main_content > h2').first().text().trim(),
      publisher: ownDivision.test(source) ? defaultPublisher : source,
      bodyDate: cleanDateText(date),
      extraAttachments: '',
    }
  },
})

const gap = columnGap()
const adapter: SourceAdapter = {
  sourceId: 'official-hunan',
  collectColumn: (column, rawCtx) => gap(async () => {
    const polite = politeContext(rawCtx)
    const ctx = column.columnId !== 'notices' ? polite : {
      ...polite,
      async fetchHtml(url: string, options?: Parameters<typeof polite.fetchHtml>[1]) {
        const entry = new URL(column.entryUrl)
        const target = new URL(url)
        if (target.origin !== entry.origin || target.pathname !== entry.pathname) {
          return polite.fetchHtml(url, { ...options, headers: { ...options?.headers, Referer: column.entryUrl } })
        }
        const page = Number(target.searchParams.get('page') || '1')
        const { data } = await polite.fetchJson<HunanSearchPage>(hunanNoticesSearchUrl, {
          method: 'POST',
          body: noticesQueryBody(page),
          signal: options?.signal,
          allow404: options?.allow404,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Referer: column.entryUrl },
        })
        const items = data?.data?.results
        if (!Array.isArray(items)) throw new Error('湖南通知公告列表 JSON 格式异常')
        const total = Number(data?.data?.total ?? 0)
        const $ = load('<div class="rt_comm"><table class="table"><tbody></tbody></table></div>')
        if (items.length === noticesPageSize && (!total || page * noticesPageSize < total)) {
          $('head').append('<meta name="hasNext" content="1">')
        }
        for (const item of items) {
          if (typeof item?.url !== 'string' || typeof item.title !== 'string') continue
          const href = normalizeNoticesItemUrl(item.url, column.entryUrl)
          const title = item.title.replace(/\s+/g, ' ').trim()
          if (!href || !title) continue
          const date = typeof item.publishedTimeStr === 'string' ? item.publishedTimeStr.trim().slice(0, 10) : ''
          $('tbody').append($('<tr>')
            .append($('<td>'))
            .append($('<td>').append($('<a>').attr('href', href).attr('title', title).text(title)))
            .append($('<td>').text(date)))
        }
        return { url: column.entryUrl, html: $.html() }
      },
    }
    const result = await inner.collectColumn(column, ctx)
    keepOwnPublishers(result, isOwnPublisher, defaultPublisher)
    return result
  }),
}

export default adapter
