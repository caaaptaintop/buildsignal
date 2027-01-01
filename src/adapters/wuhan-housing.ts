import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '武汉市住房和城市更新局'

export default htmlColumn({
  sourceId: 'official-wuhan-housing',
  publisher: defaultPublisher,
  rows: 'ul.list-t > li',
  // 互动交流征集页 /hdjl_*/detail.shtml 由脚本渲染、无正文，不入库；外站链接由白名单丢弃。
  link: 'a[href]:not([href*="/hdjl_"])',
  date: 'span.date',
  body: ['.article-box .TRS_UEDITOR', '.article-box'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.shtml`, column.entryUrl).href,
  detail($) {
    const title = $('meta[name="ArticleTitle" i]').first().attr('content')?.replace(/\s+/g, ' ').trim()
    const infoDate = $('.info > span').map((_, el) => cleanDateText($(el).text())).get().find(Boolean)
    const items = $('.articleInfo li').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const field = (name: RegExp) => items.find(text => name.test(text))?.replace(name, '').trim()
    const listedDate = field(/^发\s*布\s*日\s*期\s*[:：]\s*/)
    const source = ($('.info .source').first().text() || field(/^发\s*文\s*机\s*构\s*[:：]\s*/)
      || $('meta[name="ContentSource" i]').first().attr('content') || '').replace(/\s+/g, ' ').trim()
    return {
      title,
      publisher: !source || source === '本站' || source === '本网' ? defaultPublisher : source,
      bodyDate: infoDate || (listedDate ? cleanDateText(listedDate) : undefined),
      extraAttachments: $('#list').toString(),
    }
  },
})
