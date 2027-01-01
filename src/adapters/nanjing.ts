import { agencyField, cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '南京市城乡建设委员会'

export default htmlColumn({
  sourceId: 'official-nanjing',
  publisher: defaultPublisher,
  rows: 'ul#result > li',
  link: '.d1 a[href]',
  // .d2 为发布日期；.d3/.d4 为有效期或废止日期，不能作为发布日。
  date: 'span.d2',
  body: ['.wjnr .con .TRS_UEDITOR', '.wjnr .con'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  // 前 3 页为静态 index_{模板号}_{n-1}.html，之后才走检索接口。
  nextPage: (_, page, column) => column.entryUrl.replace(/\.html$/, `_${page - 1}.html`),
  detail($) {
    const cell = $('td').filter((_, el) => /^生成日期\s*[:：]?$/.test($(el).text().trim())).first()
    const agency = agencyField($)
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
        || $('td').filter((_, el) => /^信息名称\s*[:：]?$/.test($(el).text().trim())).first().next('td').text().trim(),
      publisher: agency || defaultPublisher,
      bodyDate: cleanDateText(cell.next('td').text()),
      extraAttachments: $('.biaoge table.t1').toString(),
    }
  },
})
