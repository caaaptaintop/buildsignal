import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '苏州市住房和城乡建设局'

export default htmlColumn({
  sourceId: 'official-suzhou',
  publisher: defaultPublisher,
  rows: 'ul.ewb-list > li.ewb-list-node',
  link: 'a[href]',
  date: 'span.ewb-list-date',
  body: '#zoom',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`nav_list_${page}.shtml`, column.entryUrl).href,
  detail($) {
    const title = $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
    const remind = $('p.ewb-article-remind').first().text().replace(/\s+/g, ' ').trim()
    const dateMatch = remind.match(/发布日期\s*[:：]\s*([^】]+)/)
    const bodyDate = dateMatch ? cleanDateText(dateMatch[1]) : undefined
    const sourceMatch = remind.match(/来源\s*[:：]\s*([^】]+)/)
    const inlineSource = sourceMatch?.[1]?.trim()
    const metaSource = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    const rawSource = metaSource || inlineSource || ''
    const publisher = !rawSource || rawSource === '本站' || rawSource === '本网' ? defaultPublisher : rawSource
    return {
      title,
      publisher,
      bodyDate,
      extraAttachments: $('.ewb-article-attach, .attachment, #attachment').toString(),
    }
  },
})
