import { selectors } from './body-selectors.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '长沙市住房和城乡建设局'

export default htmlColumn({
  sourceId: 'official-changsha',
  publisher: defaultPublisher,
  // 通知公示用 .bd_new；规范性文件（lzyj/gfxwj）用 .xxgk-list，列表标题被截断为“…”，以详情页完整标题为准。
  rows: ['.bd_new > ul > li', '.xxgk-list > ul > li'],
  link: 'a[href]',
  date: '> span',
  body: selectors['official-changsha'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const spans = $('.pages_zz > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const field = (name: RegExp) => spans.find(text => name.test(text))?.replace(name, '').trim()
    const date = field(/^发布(?:时间|日期)\s*[:：]\s*/)
    const source = field(/^(?:信息)?来源\s*[:：]\s*/) ?? ''
    return {
      title: $('h1.article-title').first().text().replace(/\s+/g, ' ').trim(),
      publisher: !source || /^(?:本站|本网|市住房(?:和)?城乡建设局|市住建局)$/.test(source) ? defaultPublisher : source,
      bodyDate: date ? cleanDateText(date) : undefined,
      extraAttachments: $('.fujian-box').toString(),
    }
  },
})
