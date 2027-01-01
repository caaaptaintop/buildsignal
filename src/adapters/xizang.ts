import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '西藏自治区住房和城乡建设厅'

export default htmlColumn({
  sourceId: 'official-xizang',
  publisher: defaultPublisher,
  rows: 'ul.u1 > li',
  link: '> a[href]',
  date: '> span',
  body: ['.xl-article .TRS_UEDITOR', '.xl-article'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const spans = $('.xl-bar > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const dateSpan = spans.find(text => /^发布时间\s*[:：]/.test(text))
    // 附件清单写在页尾脚本 `var url = '<a href=...>'` 静态字面量里，由脚本渲染到 .fjxz。
    const literal = $('script').text().match(/\bvar\s+url\s*=\s*'((?:\\.|[^'\\])*)'/)?.[1] ?? ''
    return {
      title: $('h1.xl-title').first().text().replace(/\s+/g, ' ').trim(),
      bodyDate: dateSpan ? cleanDateText(dateSpan.replace(/^发布时间\s*[:：]\s*/, '')) : undefined,
      extraAttachments: literal.replace(/\\(.)/g, '$1'),
    }
  },
})
