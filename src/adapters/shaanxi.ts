import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '陕西省住房和城乡建设厅'

export default htmlColumn({
  sourceId: 'official-shaanxi',
  publisher: defaultPublisher,
  rows: 'ul.gl-news-list > li',
  link: '> a[href]',
  date: '> span',
  body: ['.lfNewsDetail .TRS_UEDITOR', '.lfNewsDetail'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const label = $('.cm-xlso > span.cm-tit').filter((_, el) => /^时间\s*[:：]?$/.test($(el).text().trim())).first()
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || $('h1.xx-tit').first().text().trim(),
      publisher: !source || /^本[站网厅]$/.test(source) ? defaultPublisher : source,
      bodyDate: cleanDateText(label.next('span.cm-con').text()),
      extraAttachments: '',
    }
  },
})
