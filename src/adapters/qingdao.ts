import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '青岛市住房和城乡建设局'

export default htmlColumn({
  sourceId: 'official-qingdao',
  publisher: defaultPublisher,
  rows: 'ul.ul_list_list > li',
  link: '> a[href]',
  date: '.div_list_li_width_right',
  body: '.div_content_fat',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  // 静态 index_N.shtml 不存在（404），官网服务端按 ?i=N 输出第 N+1 页。
  nextPage: (_, page, column) => new URL(`index.shtml?i=${page - 1}`, column.entryUrl).href,
  detail($) {
    const box = $('.div_content_fat').first()
    const title = box.find('.head_7 h2').first().text().replace(/\s+/g, ' ').trim()
    const bodyDate = cleanDateText(box.children('.time').first().text())
    // 标题与日期和正文同在 .div_content_fat，读取后移除，避免混入正文节选。
    box.children('.head_7, .time').remove()
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
    return {
      title: title || $('meta[name="ArticleTitle" i]').first().attr('content')?.trim(),
      publisher: !source || /^本[站网局]$/.test(source) ? defaultPublisher : source,
      bodyDate,
      extraAttachments: '',
    }
  },
})
