import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '沈阳市城乡建设局'

export default htmlColumn({
  sourceId: 'official-shenyang',
  publisher: defaultPublisher,
  // 局文件发布用 .list-sp 模板；通知公告（/tzgg/）用 ul.page-right-list > li，按第一个命中的选择器取行。
  rows: ['.list-sp > .title_futi_time', 'ul.page-right-list > li'],
  // 官网把标题 <a> 嵌套在同址 <a> 内，解析后外层为空链接，取带文字的那个。
  link: '.title a[href]:not(:empty), > a[href]:not(:empty)',
  date: '.time_pub, .time',
  body: ['.article .TRS_UEDITOR', '.article .pl20'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const bodyDate = $('.article-inr > span').map((_, el) => cleanDateText($(el).text())).get().find(Boolean)
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || $('.article > h1').first().text().trim(),
      publisher: !source || /^(?:本[站网局]|沈阳(?:市)?城乡建设局)$/.test(source) ? defaultPublisher : source,
      bodyDate,
      extraAttachments: '',
    }
  },
})
