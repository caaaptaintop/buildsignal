import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '内蒙古自治区住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:内蒙古)?自治区住(?:房和城乡建设|建)厅)$/

export default htmlColumn({
  sourceId: 'official-neimenggu',
  publisher: defaultPublisher,
  rows: '.BuYuJue > ul > li',
  link: 'h3 > a[href]',
  date: '> span',
  body: ['#pare .TRS_UEDITOR', '#pare'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const info = $('.BuXiLanDiv > span').first().text().replace(/\s+/g, ' ').trim()
    const bodyDate = cleanDateText(info.match(/发布日期\s*[:：]\s*([\d-]+(?: \d{1,2}:\d{2})?)/)?.[1] ?? '')
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
      || info.match(/来源\s*[:：]\s*(\S+)/)?.[1] || ''
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || $('.BuXiLan > h1').first().text().trim(),
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate,
      // 附件是 .ea-fjxz 脚本里 var str='<a…>|<a…>' 的静态字面量，由页面 split('|') 后写出；这里只取该字面量。
      extraAttachments: $('.ea-fjxz script').first().html()?.match(/\bvar\s+str\s*=\s*'([^']*)'/)?.[1].split('|').join('\n') ?? '',
    }
  },
})
