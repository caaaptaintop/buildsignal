import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '佛山市住房和城乡建设局'

export default htmlColumn({
  sourceId: 'official-foshan',
  publisher: defaultPublisher,
  rows: '.m_right > li',
  link: 'a[href]',
  date: '> span',
  body: '.details .details_list',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page}.html`, column.entryUrl).href,
  detail($) {
    const spans = $('.details_tit > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const field = (name: RegExp) => spans.find(text => name.test(text))?.replace(name, '').trim()
    const date = field(/^发布(?:时间|日期)\s*[:：]\s*/)
    const source = field(/^(?:信息)?来源\s*[:：]\s*/) ?? ''
    return {
      // ArticleTitle 含转义的 <br/>，取 h3 文本。
      title: $('.details > h3').first().text().replace(/\s+/g, ' ').trim(),
      publisher: !source || source === '本站' || source === '本网' ? defaultPublisher : source,
      bodyDate: date ? cleanDateText(date) : undefined,
      extraAttachments: '',
    }
  },
})
