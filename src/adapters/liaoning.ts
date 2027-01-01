import type { SourceAdapter } from '../contracts/index.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '辽宁省住房和城乡建设厅'
const ownAgency = /^(?:本站|本网|(?:辽宁)?省住(?:房和城乡建设|房城乡建设|建)厅)$/

// 每个栏目目录一个实例：链接按本栏目路径过滤（厅发通知 /zjt/tftz/、厅发文件 /zjt/tfwj/lzj/ 等）。
const byDir = new Map<string, SourceAdapter>()
const forDir = (dir: string) => htmlColumn({
  sourceId: 'official-liaoning',
  publisher: defaultPublisher,
  // 只取主列表容器；侧栏"意见征集/新闻发布会"不在列表 ul 内。厅发文件栏目用 wjzy-lb 表格式模板，取"发布日期"列。
  // shortcut: 直接挂 PDF 预览器（/uiFramework/js/pdfjs/...）的条目没有详情页，按栏目路径过滤掉；若此类条目变多再单独建模。
  rows: ['ul.tp-lb-mode > li.tp-lb-li', 'ul.wjzy-lb-mode > li.wjzy-lb-li'],
  link: `p.tp-lb-title > a[href*="${dir}"], p.wjzy-lb-wjm > a[href*="${dir}"]`,
  date: 'p.tp-lb-time, p.wjzy-lb-fbrq',
  body: '.xqy-xl-room',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文正文以附件形式发布，请查看附件。',
  nextPage: $ => $('a.wzyema[title="下一页"]').first().attr('tagname'),
  detail($) {
    const spans = $('.xqy-xl-xjs > span.xqy-xl-xjsnr').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const dateSpan = spans.find(text => /^发布时间\s*[:：]/.test(text))
    const sourceSpan = spans.find(text => /^来源\s*[:：]/.test(text))
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim()
      || sourceSpan?.replace(/^来源\s*[:：]\s*/, '').trim() || ''
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || $('.xqy-xl-title').first().text().trim(),
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: dateSpan ? cleanDateText(dateSpan.replace(/^发布时间\s*[:：]\s*/, '')) : undefined,
      extraAttachments: $('.xqy-fjlist').first().html() ?? '',
    }
  },
})

const adapter: SourceAdapter = {
  sourceId: 'official-liaoning',
  collectColumn(column, ctx) {
    const dir = new URL('.', column.entryUrl).pathname
    if (!byDir.has(dir)) byDir.set(dir, forDir(dir))
    return byDir.get(dir)!.collectColumn(column, ctx)
  },
}

export default adapter
