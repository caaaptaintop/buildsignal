import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '重庆市住房和城乡建设委员会'

export default htmlColumn({
  sourceId: 'official-chongqing',
  publisher: defaultPublisher,
  rows: 'ul.gl-l > li',
  link: 'a.e[href]',
  date: '> span',
  body: ['.zwxl-article .TRS_UEDITOR', '.zwxl-article'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const title = $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
      || $('.zwxl-title').first().text().trim()
    let bodyDate: string | undefined
    $('.zwxl-bar > span.con').each((_, el) => {
      if (bodyDate) return
      const node = $(el)
      const text = node.text().replace(/\s+/g, ' ').trim()
      if (/^日期\s*[:：]?$/.test(node.prev().text().trim())) {
        bodyDate = cleanDateText(text)
        return
      }
      const prefixed = text.match(/^(?:发布|发表)?日期\s*[:：]\s*(.+)$/)
      if (prefixed) bodyDate = cleanDateText(prefixed[1])
    })
    return {
      title,
      bodyDate,
      // 传入整块 .zwxl-article HTML，确保正文普通链接与 <script> 内 hasFJ 静态字面量均被 extractAttachments 提取。
      extraAttachments: $('.zwxl-article').first().html() ?? '',
    }
  },
})
