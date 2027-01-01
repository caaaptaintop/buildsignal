import type { SourceAdapter } from '../contracts/index.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '厦门市住房和建设局'

const base = htmlColumn({
  sourceId: 'official-xiamen',
  publisher: defaultPublisher,
  rows: '.tabs_content .list_base > ul > li',
  link: 'a[href]',
  date: '> span',
  body: ['.article_content', '#trsContent .rules_text'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.htm`, column.entryUrl).href,
  detail($) {
    const time = $('.article_extend .article_time').first().text().replace(/\s+/g, ' ').trim()
    const relTime = $('script').text().match(/\bvar\s+DOCRELTIME\s*=\s*["'](\d{4}-\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)["']/)?.[1]
    return {
      title: $('.article_title, .rules_tit').first().text().replace(/\s+/g, ' ').trim(),
      bodyDate: cleanDateText(time.replace(/^(?:发布)?时间\s*[:：]\s*/, '')) || (relTime ? cleanDateText(relTime) : undefined),
      extraAttachments: $('.article_attachment').toString(),
    }
  },
})

// 列表标题链接只存在于 document.write('<a …>') 静态字面量中，列表页先展开首个字面量。
const listScript = /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?document\.write\('(<a\s[^']*<\/a>)'\)(?:(?!<\/script>)[\s\S])*<\/script>/gi

export default {
  sourceId: base.sourceId,
  collectColumn: (column, ctx) => base.collectColumn(column, { ...ctx,
    async fetchHtml(url, options) {
      const doc = await ctx.fetchHtml(url, options)
      return /\/t\d{8}_\d+\.htm$/.test(new URL(url).pathname) ? doc : { ...doc, html: doc.html.replace(listScript, '$1') }
    } }),
} satisfies SourceAdapter
