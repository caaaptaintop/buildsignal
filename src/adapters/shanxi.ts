import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '山西省住房和城乡建设厅'

export default htmlColumn({
  sourceId: 'official-shanxi',
  publisher: defaultPublisher,
  rows: '.towpage_ulli > ul > li',
  link: 'a.text_p[href]',
  date: 'a.text_span > span',
  body: ['.Article_c .TRS_UEDITOR', '.Article_c'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  nextPage: (_, page, column) => new URL(`index_${page - 1}.shtml`, column.entryUrl).href,
  detail($) {
    const title = $('.detail > h1').first().text().trim()
      || $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
    const spans = $('.detail > h6 > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const dateSpan = spans.find(text => /^发表日期\s*[:：]/.test(text))
    const bodyDate = dateSpan ? cleanDateText(dateSpan.replace(/^发表日期\s*[:：]\s*/, '')) : undefined
    const sourceSpan = spans.find(text => /^(?:信息|文章)?来源\s*[:：]/.test(text))
    const inlineSource = sourceSpan?.replace(/^(?:信息|文章)?来源\s*[:：]\s*/, '').trim()
    const metaSource = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    const rawSource = metaSource || inlineSource || ''
    const publisher = !rawSource || rawSource === '本站' || rawSource === '本网' ? defaultPublisher : rawSource
    return {
      title,
      publisher,
      bodyDate,
      extraAttachments: $('.Article_c').first().html() ?? '',
    }
  },
})
