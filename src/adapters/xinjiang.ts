import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '新疆维吾尔自治区住房和城乡建设厅'

export default htmlColumn({
  sourceId: 'official-xinjiang',
  publisher: defaultPublisher,
  rows: 'ul.innerList > li',
  link: '> a[href]',
  date: '> span.fr',
  body: ['#zoomcon', '.detail-content'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`zwgk_list_${page}.shtml`, column.entryUrl).href,
  detail($) {
    const spans = $('.tit_line > span, .detail-meta-left > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const dateSpan = spans.find(text => /^发布时间\s*[:：]/.test(text))
    const inline = spans.find(text => /^(?:文章)?来源\s*[:：]/.test(text))?.replace(/^(?:文章)?来源\s*[:：]\s*/, '').trim()
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim() || inline
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
        || $('h1.xxgk-tt-title, .detail-title').first().text().replace(/\s+/g, ' ').trim(),
      publisher: !source || /^(?:本[站网厅]|自治区住房(?:和)?城乡建设厅)$/.test(source) ? defaultPublisher : source,
      bodyDate: dateSpan ? cleanDateText(dateSpan.replace(/^发布时间\s*[:：]\s*/, '')) : undefined,
      extraAttachments: $('.detail-files').toString(),
    }
  },
})
