import { load } from 'cheerio'
import type { SourceAdapter } from '../contracts/index.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '黑龙江省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:黑龙江)?省住(?:房和城乡建设|房城乡建设|建)厅)$/
const searchPath = '/common/search/'

interface SearchPage { data?: { results?: Array<{ title?: string; url?: string; publishedTimeStr?: string }> } }

const inner = htmlColumn({
  sourceId: 'official-heilongjiang',
  publisher: defaultPublisher,
  rows: '#list > li',
  link: 'a[href]',
  date: 'span.date',
  body: '#zoomcon',
  upgradeSameHostHttps: true,
  preferBodyDate: true,
  // 静态列表只有第 1 页；后续页是页面自身调用的同站检索接口（与页面相同的 channelId/pageSize）。
  nextPage($, page) {
    const channelId = $('meta[name="channelId"]').attr('content')?.trim()
    if (!channelId || !/^[\da-f]{32}$/.test(channelId)) return undefined
    const pageSize = $('#pageSize').attr('value')?.trim() || '15'
    return `${searchPath}${channelId}?_isAgg=true&_isJson=true&_pageSize=${pageSize}&_template=index&page=${page}`
  },
  detail($) {
    const dateText = $('.article_attr_l > span.date').first().text().replace(/\s+/g, ' ').trim()
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
      || $('.article_attr_l > span.ly b').first().text().trim()
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || $('h1.article_title').first().text().trim(),
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: cleanDateText(dateText.replace(/^日期\s*[:：]\s*/, '')),
      extraAttachments: $('.article_attachments').first().html() ?? '',
    }
  },
})

// 检索接口要求同站 Referer（页面 AJAX 自带），返回 JSON；这里转成与静态列表同构的 HTML 交给 htmlColumn。
const adapter: SourceAdapter = {
  sourceId: 'official-heilongjiang',
  async collectColumn(column, ctx) {
    const result = await inner.collectColumn(column, { ...ctx, async fetchHtml(url, options) {
      if (!new URL(url).pathname.startsWith(searchPath)) return ctx.fetchHtml(url, options)
      const { url: finalUrl, data } = await ctx.fetchJson<SearchPage>(url,
        { ...options, headers: { ...options?.headers, Referer: column.entryUrl } })
      const channelId = new URL(url).pathname.slice(searchPath.length)
      const $ = load('<ul id="list"></ul>')
      $('head').append($('<meta name="channelId">').attr('content', channelId))
      $('body').append($('<input id="pageSize">').attr('value', new URL(url).searchParams.get('_pageSize') ?? '15'))
      for (const row of data?.data?.results ?? []) {
        if (!row.url || !row.title) continue
        $('#list').append($('<li>').append($('<a>').attr('href', row.url).attr('title', row.title).text(row.title))
          .append($('<span class="date">').text(row.publishedTimeStr ?? '')))
      }
      return { url: finalUrl, html: $.html() }
    } })
    return result
  },
}

export default adapter
