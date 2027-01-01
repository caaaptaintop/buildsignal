import { agencyField } from './shanghai.js'
import { extractLabeledDate, extractLabeledText, zjJpaasColumn } from './zj-jpaas.js'

const defaultPublisher = '浙江省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|省建设厅|浙江省建设厅|浙江省住房和城乡建设厅)$/

export default zjJpaasColumn({
  sourceId: 'official-zhejiang',
  publisher: defaultPublisher,
  body: '#zoom',
  parseList($) {
    return $('.page-content > a[href]').toArray().flatMap(el => {
      const a = $(el)
      const href = a.attr('href')?.trim()
      if (!href) return []
      const title = a.attr('title')?.trim() || a.text().replace(/\s+/g, ' ').trim()
      // 列表日期 span 内含换行与空格（如 "2026-\n 12-\n 14"），需压缩空白。
      const listDate = a.next('span').text().replace(/\s+/g, '') || undefined
      return [{ url: href, title, listDate }]
    })
  },
  detail($) {
    const timeCell = $('td').filter((_, el) => /发布时间\s*[:：]/.test($(el).text()) && $(el).children('table').length === 0).first().text()
    const source = agencyField($)
      || extractLabeledText(timeCell, /信息来源|来源/)
      || $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    return {
      title: $('h1').first().text().replace(/\s+/g, ' ').trim() || undefined,
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: extractLabeledDate(timeCell, /发布时间|发布日期/),
    }
  },
})
