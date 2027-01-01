import { load } from 'cheerio'
import type { SourceAdapter } from '../contracts/index.js'
import { agencyField, cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '湖北省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|省住建厅|省住房和城乡建设厅|湖北省住建厅|湖北省住房和城乡建设厅)$/
const pageSize = 20

interface HubeiPolicyItem {
  FILENAME?: unknown
  URL?: unknown
  DOCRELTIME?: unknown
  PUBLISHER?: unknown
}

function tableField($: ReturnType<typeof load>, pattern: RegExp) {
  const cell = $('table td, table th').filter((_, el) => pattern.test($(el).text().replace(/\s+/g, ' ').trim())).first()
  return cell.next('td').text().replace(/\s+/g, ' ').trim()
}

const base = htmlColumn({
  sourceId: 'official-hubei',
  publisher: defaultPublisher,
  rows: 'ul.hb-policy-list > li',
  link: 'a[href]',
  date: 'span.date',
  listPublisher: 'span.pub',
  body: ['.TRS_UEDITOR', '.view'],
  upgradeSameHostHttps: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: () => undefined,
  detail($) {
    const source = agencyField($) || $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    const pubDate = tableField($, /^发布日期\s*[:：]?$/)
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
        || $('h2').first().text().replace(/\s+/g, ' ').trim() || undefined,
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: pubDate ? cleanDateText(pubDate) : undefined,
      extraAttachments: $('ul#list').first().html() ?? '',
    }
  },
})

// 工作动态（/bmdt/dtyw/gzdt/）是静态 TRS 列表：ul#share > li，翻页 index_N.shtml；详情日期取 meta PubDate（与页面时间一致）。
const news = htmlColumn({
  sourceId: 'official-hubei',
  publisher: defaultPublisher,
  rows: 'ul#share > li',
  link: 'h4 a[href]',
  date: 'span.date',
  body: ['.TRS_UEDITOR', '.view'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.shtml`, column.entryUrl).href,
  detail($) {
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || undefined,
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      extraAttachments: $('ul#list').first().html() ?? '',
    }
  },
})

// 湖北规范性文件列表由前端请求同站全量静态 JSON（zcwj.json）渲染；单次请求后按 maxPages * 20 切片交给 htmlColumn。
const adapter: SourceAdapter = {
  sourceId: base.sourceId,
  collectColumn: (column, ctx) => column.columnId === 'news' ? news.collectColumn(column, ctx) : base.collectColumn(column, {
    ...ctx,
    async fetchHtml(url, options) {
      if (url !== column.entryUrl) return ctx.fetchHtml(url, options)
      const jsonUrl = new URL('zcwj.json', column.entryUrl).href
      const { url: finalUrl, data } = await ctx.fetchJson<{ data?: HubeiPolicyItem[] }>(jsonUrl, {
        ...options,
        headers: { ...options?.headers, Referer: column.entryUrl },
      })
      if (!Array.isArray(data?.data)) throw new Error('湖北规范性文件列表 JSON 格式异常')
      const $ = load('<ul class="hb-policy-list"></ul>')
      const items = data.data.slice(0, ctx.maxPages * pageSize)
      for (const item of items) {
        if (typeof item?.URL !== 'string' || typeof item.FILENAME !== 'string') continue
        const title = item.FILENAME.trim()
        const href = item.URL.trim()
        if (!title || !href) continue
        // zcwj.json 中 PUBDATE 为成文日期，DOCRELTIME 对应详情页表格「发布日期」与 meta PubDate。
        const date = typeof item.DOCRELTIME === 'string' ? item.DOCRELTIME.trim() : ''
        const pub = typeof item.PUBLISHER === 'string' ? item.PUBLISHER.trim() : ''
        $('ul').append($('<li></li>')
          .append($('<a></a>').attr('href', href).attr('title', title).text(title))
          .append($('<span class="date"></span>').text(date))
          .append($('<span class="pub"></span>').text(pub)))
      }
      return { url: finalUrl, html: $.html() }
    },
  }),
}

export default adapter
