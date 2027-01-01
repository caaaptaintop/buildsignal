import { htmlColumn } from './shanghai.js'

const defaultPublisher = '乌鲁木齐市住房和城乡建设局'

export default htmlColumn({
  sourceId: 'official-urumqi',
  publisher: defaultPublisher,
  rows: '#list-data ul.list > li',
  link: 'a[href]',
  date: '> span',
  body: '#NewsContent',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`common_list_${page}.shtml`, column.entryUrl).href,
  detail($) {
    // 页面日期拆成年、月、日、时分四个节点。
    const time = $('.list-fl .time').first()
    const [year, clock] = time.find('p.year').map((_, el) => $(el).text().trim()).get()
    const month = time.find('#tbsj1').text().trim()
    const day = time.find('#tbsj2').text().trim()
    const source = $('#zrdw').first().text().replace(/\s+/g, ' ').trim()
    return {
      title: $('.list-fr.detail > h1').first().text().replace(/\s+/g, ' ').trim(),
      publisher: !source || /^(?:本站|本网|市住建局|市住房和城乡建设局)$/.test(source) ? defaultPublisher : source,
      bodyDate: year && month && day ? `${year}-${month}-${day}${/^\d{1,2}:\d{2}$/.test(clock ?? '') ? ' ' + clock : ''}` : undefined,
      extraAttachments: '',
    }
  },
})
