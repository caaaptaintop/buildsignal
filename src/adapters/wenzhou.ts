import { agencyField } from './shanghai.js'
import { extractLabeledDate, extractLabeledText, zjJpaasColumn } from './zj-jpaas.js'

const defaultPublisher = '温州市住房和城乡建设局'
const ownAgency = /^(?:本站|本网|市住建局|温州市建设局|温州市住房和城乡建设局)$/

export default zjJpaasColumn({
  sourceId: 'official-wenzhou',
  publisher: defaultPublisher,
  body: ['#zw', '#zoom'],
  parseList($) {
    return $('.page-content li').toArray().flatMap(el => {
      const li = $(el)
      const a = li.find('a[href]').first()
      const href = a.attr('href')?.trim()
      if (!href) return []
      const title = a.attr('title')?.trim() || a.text().replace(/\s+/g, ' ').trim()
      const listDate = li.children('span').first().text().replace(/\s+/g, ' ').trim() || undefined
      return [{ url: href, title, listDate }]
    })
  },
  detail($) {
    const infoText = $('div.info').first().text()
    const source = extractLabeledText(infoText, /来源|信息来源/)
      || $('meta[name="ContentSource" i]').first().attr('content')?.trim()
      || agencyField($)
    return {
      title: $('div.titt').first().text().replace(/\s+/g, ' ').trim()
        || $('h1').first().text().replace(/\s+/g, ' ').trim() || undefined,
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      // 使用 div.info「发布日期」，不取 table.xxgk_article 里的「成文日期」。
      bodyDate: extractLabeledDate(infoText, /发布日期|发布时间/),
    }
  },
})
