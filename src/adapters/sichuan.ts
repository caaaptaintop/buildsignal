import type { SourceAdapter } from '../contracts/index.js'
import { keepOwnPublishers, politeContext } from './polite.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '四川省住房和城乡建设厅'
// 来源多为厅内处室（如“厅勘设科技处”），归并为厅；其余须是省内住建部门（含“住房和城乡建设/住建”字样）。
// 住建部及其直属单位转发件不属本主体住建系统，与缺失、其他机构一样不入库。
// 厅直属单位以简称署来源（2026-12-16 实见：省岗培注册中心、省招标总站、省消防勘设中心），存为“四川”+简称；未列入的简称不入库。
const ownDivision = /^(?:厅|(?:四川)?省住(?:房和城乡建设|房城乡建设|建)厅)/
const ownUnit = /^(?:四川)?省(?:岗培注册中心|招标总站|消防勘设中心)$/
export const isOwnPublisher = (value: string) => value === defaultPublisher || ownUnit.test(value)
  || (/住房和城乡建设|住房城乡建设|住建/.test(value) && !/建设部|住建部/.test(value))

const inner = htmlColumn({
  sourceId: 'official-sichuan',
  publisher: '',
  // 两栏同一静态模板；页面内裸 IP 只用于关键词搜索，不请求。
  rows: '.box_list > ul > li',
  link: 'a[href]',
  date: '> span',
  body: '.content-main-body',
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage: (_, page, column) => new URL(`article_list_${page}.shtml`, column.entryUrl).href,
  detail($) {
    const items = $('.content-header > ul:not([id]) > li').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const source = items.find(text => /^来源\s*[:：]/.test(text))?.replace(/^来源\s*[:：]\s*/, '').trim() ?? ''
    const date = items.find(text => /^发布时间\s*[:：]/.test(text))?.replace(/^发布时间\s*[:：]\s*/, '') ?? ''
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim() || $('.content-header h1').first().text().trim(),
      publisher: ownDivision.test(source) ? defaultPublisher : ownUnit.test(source) ? source.replace(/^(?:四川)?/, '四川') : source,
      bodyDate: cleanDateText(date),
      extraAttachments: '',
    }
  },
})

const adapter: SourceAdapter = {
  sourceId: 'official-sichuan',
  async collectColumn(column, ctx) {
    const result = await inner.collectColumn(column, politeContext(ctx))
    keepOwnPublishers(result, isOwnPublisher, defaultPublisher)
    return result
  },
}

export default adapter
