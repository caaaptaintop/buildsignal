import { load } from 'cheerio'
import type { SourceAdapter } from '../contracts/index.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '郑州市城乡建设局'

const base = htmlColumn({
  sourceId: 'official-zhengzhou',
  publisher: defaultPublisher,
  rows: 'ul.news-list > li',
  link: 'a[href]',
  date: 'em',
  body: '.news_content_content',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page}.jhtml`, column.entryUrl).href,
  detail($) {
    const title = $('.sub-content .big-title').first().text().replace(/\s+/g, ' ').trim()
      || $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
    const info = $('.sub-content .small-title').first().text().replace(/\s+/g, ' ').trim()
    const dateMatch = info.match(/时间\s*[:：]\s*(.+)$/)
    const source = info.match(/来源\s*[:：]\s*(\S+)/)?.[1]?.trim() ?? ''
    return {
      title,
      publisher: !source || source === '本站' || source === '本网' ? defaultPublisher : source,
      bodyDate: dateMatch ? cleanDateText(dateMatch[1]) : undefined,
      extraAttachments: $('.news_content_attachments').toString(),
    }
  },
})

// 列表行是 ul.news-list 下的裸 <a>，htmlColumn 只在行内查找链接，先把每个 <a> 包成 <li>。
const adapter: SourceAdapter = {
  sourceId: base.sourceId,
  collectColumn: (column, ctx) => base.collectColumn(column, { ...ctx, async fetchHtml(url, options) {
    const doc = await ctx.fetchHtml(url, options)
    const $ = load(doc.html)
    const bare = $('ul.news-list > a')
    if (!bare.length) return doc
    bare.wrap('<li></li>')
    return { ...doc, html: $.html() }
  } }),
}

export default adapter
