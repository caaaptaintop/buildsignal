import { harbinInfo, selectors } from './body-selectors.js'
import { load } from 'cheerio'
import type { ColumnDefinition, SourceAdapter } from '../contracts/index.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '哈尔滨市住房和城乡建设局'
const ownAgency = /^(?:本站|本网|市住建局|哈尔滨市住建局|哈尔滨市住房和城乡建设局)$/
const searchPath = '/common/search/'
// 栏目 → 门户检索 channelId（来自各栏目入口页 meta#channelId）
const channelIds: Record<string, string> = {
  'department-documents': '0dfc9c00f7384897a7241261b1be6a0f',
  notices: '2a76bba3921849b991a835317bc96fb3',
}
// 通知公告约八成是小区物业招投标流程公告（招标/流标/定标结果公示等），按标题排除；“评审结果公示”等非招标标题不受影响。
export const harbinTenderNoise = /^(?:招标|流标|废标|中标|定标|评标|开标|竞标|终止|中止)[^-—－]{0,6}[-—－]|既有物业|物业.*(?:招标|采购)/
const policyException = /政策|办法|实施意见|指导意见|规划|方案|规定|管理办法|改革|行动计划|工作指引|条例/
const pageSize = 10

interface SearchPage {
  data?: {
    results?: Array<{ title?: string; url?: string; publishedTimeStr?: string }>
  }
}

function searchUrl(column: ColumnDefinition, page: number) {
  const channelId = channelIds[column.columnId]
  if (!channelId) throw new Error('哈尔滨未登记栏目 channelId: ' + column.columnId)
  return new URL(
    `${searchPath}${channelId}?_isAgg=true&_isJson=true&_pageSize=${pageSize}&_template=index&_rangeTimeGte=&_channelName=&page=${page}`,
    column.entryUrl,
  ).href
}

const inner = htmlColumn({
  sourceId: 'official-harbin',
  publisher: defaultPublisher,
  rows: '#list > li',
  link: 'a[href]',
  date: 'span.date',
  body: selectors['official-harbin'],
  upgradeSameHostHttps: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  nextPage(_, page, column) {
    return searchUrl(column, page)
  },
  detail($) {
    const info = harbinInfo($)
    const source = $('meta[name="ContentSource" i]').first().attr('content')?.trim() || info.source
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim()
        || $('h1').first().text().replace(/\s+/g, ' ').trim() || undefined,
      publisher: !source || ownAgency.test(source) ? defaultPublisher : source,
      bodyDate: cleanDateText(info.date),
      extraAttachments: '',
    }
  },
})

// 哈尔滨市政府门户部门公开列表走同站 /common/search/<channelId> JSON 接口（需同站 Referer）；
// 转成列表 HTML 复用 htmlColumn；详情 meta PubDate 实测为编辑修改时间，同 heilongjiang 处理。
const adapter: SourceAdapter = {
  sourceId: 'official-harbin',
  async collectColumn(column, ctx) {
    const result = await inner.collectColumn(column, {
      ...ctx,
      async fetchHtml(url, options) {
        const target = url === column.entryUrl ? searchUrl(column, 1) : url
        if (!new URL(target).pathname.startsWith(searchPath)) {
          return ctx.fetchHtml(url, { ...options, headers: { ...options?.headers, Referer: column.entryUrl } })
        }
        const { url: finalUrl, data } = await ctx.fetchJson<SearchPage>(target, {
          ...options,
          headers: { ...options?.headers, Referer: column.entryUrl },
        })
        if (!Array.isArray(data?.data?.results)) throw new Error('哈尔滨部门公开列表 JSON 格式异常')
        const $ = load('<ul id="list"></ul>')
        for (const row of data.data.results) {
          if (!row.url || !row.title) continue
          $('#list').append($('<li>')
            .append($('<a>').attr('href', row.url).attr('title', row.title).text(row.title))
            .append($('<span class="date">').text(row.publishedTimeStr ?? '')))
        }
        return { url: finalUrl, html: $.html() }
      },
    })
    if (column.columnId === 'notices') result.articles = result.articles.filter(a => !(harbinTenderNoise.test(a.title) && (!policyException.test(a.title) || /公告|公示|流标|中标|招标|招聘|面试|招考/.test(a.title))))
    return result
  },
}

export default adapter
