import { agencyField, htmlColumn } from './shanghai.js'

export default htmlColumn({
  sourceId: 'official-jiangsu', publisher: '江苏省住房和城乡建设厅',
  rows: '.xlt_table0 tr.tr_main_value_odd, .xlt_table0 tr.tr_main_value_even',
  link: 'a.bt_link[href]', date: '> td:nth-child(3)', body: '#zoom',
  nextPage(_, page, column) {
    const url = new URL(column.entryUrl)
    url.searchParams.set('currpage', String(page))
    return url.href
  },
  detail($) {
    return { title: $('.bt-article-02 > .tit').first().text().trim() || $('meta[name="ArticleTitle"]').attr('content')?.trim(),
      publisher: agencyField($), extraAttachments: $('.attachment, #attachment, .article_attachment').toString() }
  },
})
