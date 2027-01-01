import { htmlColumn } from './shanghai.js'

export default htmlColumn({
  sourceId: 'official-shenzhen', publisher: '深圳市住房和建设局',
  rows: 'ul.ftdt-list > li', link: '> a[href]', date: '> span', body: '#main',
  nextPage: $ => $('a.next[href]:not([download])').first().attr('href'),
  detail($) {
    const main = $('#main').first()
    const title = main.siblings('h1').first().text().trim()
    const last = main.find('p').last()
    const signer = /^\d{4}年\d{1,2}月\d{1,2}日$/.test(last.text().trim()) ? last.prev('p').text().trim() : ''
    const info = $('.article_info .f-fl > i').map((_, el) => $(el).text().trim()).get()
    const source = info.find(value => /^(?:文章|信息)?来源\s*[:：]/.test(value))
    const section = main.closest('.article_article, article')
    const wrapper = section.length ? section : main.parent().not('body, html')
    const scripts = wrapper.length ? wrapper.find('script') : main.siblings('script').add(main.siblings('.article_pdf, #fjdown').find('script'))
    const attachmentScripts = scripts.filter((_, el) => !$(el).closest('nav,header,footer,[role="navigation"]').length
      && /\bhasFJ\b|\bdocument\s*\.\s*write/.test($(el).html() ?? ''))
    return { title,
      publisher: signer && title.startsWith(signer + '关于') ? signer : source?.replace(/^[^：:]+[:：]\s*/, ''),
      bodyDate: info.find(value => /^(?:发布时间|发布日期|时间)\s*[:：]|^\d{4}[-/.年]/.test(value)),
      extraAttachments: main.siblings('.article_pdf').toString() + attachmentScripts.toString() }
  },
})
