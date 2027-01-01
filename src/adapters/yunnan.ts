import { selectors } from './body-selectors.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '云南省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:云南)?省住(?:房和城乡建设|房城乡建设|建)厅)$/

export default htmlColumn({
  sourceId: 'official-yunnan',
  publisher: defaultPublisher,
  rows: '.news-list ul.list > li.list-item',
  link: 'a[href]',
  date: '.time',
  body: selectors['official-yunnan'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const info = $('.public-title-nav .title-left').first()
    const timeText = info.find('span.time').first().text().replace(/\s+/g, ' ').trim()
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
      || info.find('span.source').first().text().replace(/^\s*来源\s*[:：]\s*/, '').trim()
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
        || $('.public-title-nav > .title').first().text().replace(/\s+/g, ' ').trim(),
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: cleanDateText(timeText.replace(/^时间\s*[:：]\s*/, '')),
      extraAttachments: $('#public-annex-downLoad .annex-content').first().html() ?? '',
    }
  },
})
