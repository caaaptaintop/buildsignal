import { load } from 'cheerio'
import type { SourceAdapter } from '../contracts/index.js'
import { agencyField, cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '广州市住房和城乡建设局'

interface GkmlArticle { url?: unknown; title?: unknown; first_publish_time?: unknown; display_publish_time?: unknown }

const base = htmlColumn({
  sourceId: 'official-guangzhou',
  publisher: defaultPublisher,
  rows: 'ul.gkml-list > li',
  link: 'a[href]',
  date: 'span.date',
  body: '.content .article-content',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage(_, page, column) {
    const url = new URL(column.entryUrl)
    url.searchParams.set('page', String(page))
    return url.href
  },
  detail($) {
    const dateRow = $('.content .date-row').first().text().replace(/\s+/g, ' ').trim()
    const dateMatch = dateRow.match(/发布日期\s*[:：]\s*(.+)$/)
    return {
      title: ($('meta[name="ArticleTitle" i]').first().attr('content')
        || $('.content h1.title').first().text()).replace(/\s+/g, ' ').trim(),
      // ContentSource 为“本网”，以信息公开表格的发布机构为准。
      publisher: agencyField($) || defaultPublisher,
      bodyDate: dateMatch ? cleanDateText(dateMatch[1]) : undefined,
      extraAttachments: '',
    }
  },
})

function listDate(seconds: unknown) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return ''
  return new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' ')
}

// 广东统一 gkmlpt 目录列表只提供 JSON；转成列表 HTML 后复用 htmlColumn 的分页、日期与详情解析。
// 实测详情页可见「发布日期」= first_publish_time（实际上线）；meta PubDate = display_publish_time（编辑设定的显示时间，
// 常早于上线 1–4 天，介于成文日期 date 与上线之间）。列表取 first_publish_time 与可见发布日期同义。
const adapter: SourceAdapter = {
  sourceId: base.sourceId,
  async collectColumn(column, ctx) {
    const result = await base.collectColumn(column, { ...ctx, async fetchHtml(url, options) {
    if (!new URL(url).pathname.startsWith('/gkmlpt/api/')) return ctx.fetchHtml(url, options)
    const { url: finalUrl, data } = await ctx.fetchJson<{ articles?: GkmlArticle[] }>(url, options)
    if (!Array.isArray(data?.articles)) throw new Error('gkmlpt 列表响应格式异常')
    const $ = load('<ul class="gkml-list"></ul>')
    for (const item of data.articles) {
      if (typeof item?.url !== 'string' || typeof item.title !== 'string') continue
      $('ul').append($('<li></li>')
        .append($('<a></a>').attr('href', item.url).attr('title', item.title).text(item.title))
        .append($('<span class="date"></span>').text(listDate(item.first_publish_time) || listDate(item.display_publish_time))))
    }
    return { url: finalUrl, html: $.html() }
    } })
    return result
  },
}

export default adapter
