import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '安徽省住房和城乡建设厅'

export default htmlColumn({
  sourceId: 'official-anhui',
  publisher: defaultPublisher,
  rows: ['ul.doc_list.list-6813251 > li', 'ul.doc_list > li'],
  link: '.doc-title a[href]',
  date: '.doc-time span.date',
  body: '.con_main .newscontnet',
  upgradeSameHostHttps: true,
  preferBodyDate: true,
  nextPage: (_, page, column) => new URL(`/content/column/6813251?pageIndex=${page}`, column.entryUrl).href,
  detail($) {
    const title = $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
      || $('.con_main h1, h1').first().text().trim()
    const spans = $('.newsinfo > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const dateSpan = spans.find(text => /^(?:发布|发表)?日期\s*[:：]/.test(text))
    const bodyDate = dateSpan ? cleanDateText(dateSpan.replace(/^(?:发布|发表)?日期\s*[:：]\s*/, '')) : undefined
    const sourceSpan = spans.find(text => /^(?:信息|文章)?来源\s*[:：]/.test(text))
    const inlineSource = sourceSpan?.replace(/^(?:信息|文章)?来源\s*[:：]\s*/, '').trim()
    const metaSource = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    const rawSource = metaSource || inlineSource || ''
    const publisher = !rawSource || rawSource === '本站' || rawSource === '本网' || rawSource === '省住房城乡建设厅'
      ? defaultPublisher
      : rawSource
    return {
      title,
      publisher,
      bodyDate,
      extraAttachments: '',
    }
  },
})
