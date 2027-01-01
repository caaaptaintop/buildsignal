import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '宁夏回族自治区住房和城乡建设厅'

export default htmlColumn({
  sourceId: 'official-ningxia',
  publisher: defaultPublisher,
  rows: 'ul.sj-list > li',
  link: '> a[href]',
  date: '> time',
  body: ['#ofdneed', '.v_news_content'],
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`index_${page - 1}.html`, column.entryUrl).href,
  detail($) {
    const header = $('article.article > header').first()
    const time = header.find('time').first().text().replace(/\s+/g, ' ').trim()
    const inline = header.find('span').map((_, el) => $(el).text().trim()).get()
      .find(text => /^文章来源\s*[:：]/.test(text))?.replace(/^文章来源\s*[:：]\s*/, '').trim()
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim() || inline
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || header.find('h1').first().text().trim(),
      publisher: !source || /^(?:本[站网厅]|自治区住房(?:和)?城乡建设厅)$/.test(source) ? defaultPublisher : source,
      bodyDate: cleanDateText(time.replace(/^发布时间\s*[:：]\s*/, '')),
      // hasFJ 附件脚本位于正文容器之外的 .nr 内。
      extraAttachments: $('.nr').first().html() ?? '',
    }
  },
})
