import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '广东省住房和城乡建设厅'

export default htmlColumn({
  sourceId: 'official-guangdong',
  publisher: defaultPublisher,
  rows: 'ul.news_group_list > li',
  link: 'a[href]',
  date: 'h6.mb-2',
  body: '.news-article',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  nextPage: (_, page, column) => new URL(`index_${page}.html`, column.entryUrl).href,
  detail($) {
    const metaTitle = $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
    const infoText = $('.news-title-date').first().text().replace(/\s+/g, ' ').trim()
    const bodyDate = cleanDateText(infoText)
    const metaSource = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    const inlineSource = infoText.match(/来源\s*[:：]\s*([^\s]+)/)?.[1]?.trim()
    const rawSource = metaSource || inlineSource || ''
    const publisher = !rawSource || rawSource === '本网' || rawSource === '本站' ? defaultPublisher : rawSource
    return {
      title: metaTitle,
      publisher,
      bodyDate,
      extraAttachments: $('#ATTACHMENTS').toString(),
    }
  },
})
