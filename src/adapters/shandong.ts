import type { SourceAdapter } from '../contracts/index.js'
import { keepOwnPublishers, politeContext } from './polite.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '山东省住房和城乡建设厅'
// 住建部及其直属单位转发件不属本主体住建系统。
export const isOwnPublisher = (value: string) => /住房和城乡建设|住房城乡建设|住建/.test(value) && !/建设部|住建部/.test(value)

// 入口是信息公开组合页，真实全量列表由 /module/xxgk/dynamic.js 的 funGoMobilePage 以 POST search.jsp（isAllList=1）加载；
// 字段与浏览器表单一致，infotypeId 取自入口 URL 的 number 参数，翻页只改 currpage。
export function listRequest(entryUrl: string, page: number) {
  const entry = new URL(entryUrl)
  return {
    url: new URL('/module/xxgk/search.jsp', entry).href,
    body: new URLSearchParams({ standardXxgk: '1', isAllList: '1', texttype: '', fbtime: '', vc_all: '', vc_filenumber: '',
      vc_title: '', vc_number: '', currpage: String(page), sortfield: 'top:0,createdatetime:0,orderid:0', fields: '',
      fieldConfigId: '', hasNoPages: '', infoCount: '', infotypeId: entry.searchParams.get('number') ?? '', jdid: '14',
      divid: 'div160091', area: '' }),
  }
}

const inner = htmlColumn({
  sourceId: 'official-shandong',
  publisher: '',
  rows: '.zfxxgk_zdgkc li',
  link: 'a[href]',
  date: 'b',
  body: '.wz_wordbox',
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  // 列表页用入口 URL 加 currpage 作为去重键，实际请求在下方 fetchHtml 中改为 POST。
  nextPage: (_, page, column) => column.entryUrl + '&currpage=' + page,
  detail($) {
    const time = $('.wz_timeshare_box .time').first().text().replace(/\s+/g, ' ').trim()
    return {
      title: $('meta[name="ArticleTitle" i]').first().attr('content')?.trim(),
      publisher: $('meta[name="contentSource" i]').first().attr('content')?.trim(),
      bodyDate: cleanDateText(time.replace(/^发布日期\s*[:：]\s*/, '')),
      extraAttachments: '',
    }
  },
})

const adapter: SourceAdapter = {
  sourceId: 'official-shandong',
  async collectColumn(column, ctx) {
    const polite = politeContext(ctx)
    const listPath = new URL(column.entryUrl).pathname
    const result = await inner.collectColumn(column, { ...polite,
      async fetchHtml(url, options) {
        const target = new URL(url)
        if (target.pathname !== listPath) return polite.fetchHtml(url, options)
        const request = listRequest(column.entryUrl, Number(target.searchParams.get('currpage') ?? '1'))
        const doc = await polite.fetchHtml(request.url, { ...options, method: 'POST', body: request.body,
          headers: { ...options?.headers, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Referer: column.entryUrl } })
        return { url, html: doc.html }
      } })
    keepOwnPublishers(result, isOwnPublisher, defaultPublisher)
    return result
  },
}

export default adapter
