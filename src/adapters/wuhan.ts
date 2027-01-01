import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '武汉市自然资源和城乡建设局'

export default htmlColumn({
  sourceId: 'official-wuhan',
  publisher: defaultPublisher,
  rows: 'ul.gsggzx-ul > li',
  link: 'a[href]',
  date: 'p.item_wzrq',
  body: ['.article-box .TRS_UEDITOR', '.article-box'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  // TRS createPageHTML：第 2 页为 index_1.shtml。
  nextPage: (_, page, column) => new URL(`index_${page - 1}.shtml`, column.entryUrl).href,
  detail($) {
    const title = ($('meta[name="ArticleTitle" i]').first().attr('content')
      || $('.wzmx-title').first().text()).replace(/\s+/g, ' ').trim()
    const spans = $('.wzmx-info > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const bodyDate = spans.map(text => cleanDateText(text)).find(Boolean)
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.replace(/\s+/g, ' ').trim() ?? ''
    return {
      title,
      publisher: !source || source === '本站' || source === '本网' ? defaultPublisher : source,
      bodyDate,
      extraAttachments: $('#list').toString(),
    }
  },
})
