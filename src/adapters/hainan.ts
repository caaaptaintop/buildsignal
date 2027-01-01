import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '海南省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:海南)?省住(?:房和城乡建设|房城乡建设|建)厅)$/

export default htmlColumn({
  sourceId: 'official-hainan',
  publisher: defaultPublisher,
  // 部门文件列表（/szjt/0503/）；政策文件总览页只是 iframe + 5 条摘要，没有翻页。
  rows: '.con-right .list_div',
  link: '.list-right_title a[href*="/szjt/05"]',
  date: 'td[align="left"]',
  body: '#zoomcon',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  nextPage: (_, page, column) => new URL(`nlist2_${page}.shtml`, column.entryUrl).href,
  detail($) {
    const field = (label: string) => {
      const strong = $('strong').filter((_, el) => $(el).text().replace(/\s+/g, '') === label + '：').first()
      const span = strong.parent()
      const copy = span.clone()
      copy.find('strong').remove()
      return copy.text().replace(/\s+/g, ' ').trim()
    }
    const source = field('发文机关') || $('meta[name="ContentSource" i]').first().attr('content')?.trim() || ''
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim(),
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: cleanDateText(field('发布日期')),
      extraAttachments: '',
    }
  },
})
