import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '河南省住房和城乡建设厅'

export default htmlColumn({
  sourceId: 'official-henan',
  publisher: defaultPublisher,
  rows: '.newsList > ul > li',
  link: 'a[href]',
  date: 'span.date',
  body: '#content .conBox',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const title = $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
    const spans = $('.moreInfo .source > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const dateSpan = spans.find(text => /^发布日期\s*[:：]/.test(text))
    const bodyDate = dateSpan ? cleanDateText(dateSpan.replace(/^发布日期\s*[:：]\s*/, '')) : undefined
    const sourceSpan = spans.find(text => /^(?:信息|文章)?来源\s*[:：]/.test(text))
    const inlineSource = sourceSpan?.replace(/^(?:信息|文章)?来源\s*[:：]\s*/, '').trim()
    const metaSource = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    const rawSource = metaSource || inlineSource || ''
    const publisher = !rawSource || rawSource === '本站' || rawSource === '本网' ? defaultPublisher : rawSource
    return {
      title,
      publisher,
      bodyDate,
      extraAttachments: '',
    }
  },
})
