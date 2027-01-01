import type { AdapterColumnResult, SourceAdapter } from '../contracts/index.js'
import { auditUrl } from '../shared/url.js'
import { collectDetails, pageUrl, type ListRow } from './beijing.js'
import { columnGap, keepOwnPublishers, politeContext } from './polite.js'

const defaultPublisher = '江西省住房和城乡建设厅'
// 来源多为“省住房和城乡建设厅”或厅内处室（“厅村镇建设处”“厅机关党委”），归并为厅；
// 明确直属单位含“省住房保障和公积金管理中心”及“省城镇发展服务中心”及其内设处室（后者实见省略“省”字写法）。
// 媒体转载（如“中华建设网”）、住建部及其他机构、来源缺失一律不入库。
const ownDivision = /^(?:(?:江西)?省住房(?:和|与)?城乡建设厅|厅[^网报]+(?:处|局|委|室|办|队|会|）|\)))/
const housingCenter = /^(?:江西)?省住房保障和公积金管理中心$/
// 仅匹配省城镇发展服务中心本级或其单一内设处室，拒绝空格/顿号/逗号等联合署名及他机构、媒体号。
const urbanCenter = /^(?:(?:江西)?省)?城镇发展服务中心(?:(?![^处室科办]*(?:省|市|县|区|部|厅|局|委|府|公司|集团|学院|大学|中心|网|报|和|与|及))[\u4e00-\u9fa5]{1,12}(?:处|室|科|办))?$/
export const isOwnPublisher = (value: string) =>
  value === defaultPublisher || housingCenter.test(value.trim()) || urbanCenter.test(value.trim())
export const normalizePublisher = (value: string) => {
  const trimmed = value.trim()
  if (urbanCenter.test(trimmed)) return '江西省城镇发展服务中心'
  const source = trimmed.replace(/\s+/g, '')
  if (ownDivision.test(source)) return defaultPublisher
  if (housingCenter.test(source)) return source.replace(/^(?:江西)?/, '江西')
  return source
}

interface QueryItem { source?: { title?: string; pubDate?: string; urls?: string; contentSource?: string } }
interface QueryPage { data?: { total?: number; results?: QueryItem[] } }

// 列表由同站 POST /queryList（commonApi.getQueryList）加载，每条带全文，单条可超 1MB；
// 故每个官网页（15 条）拆成 3 次 pageSize=5 请求，避免单个响应逼近 5MB 上限。
const sitePageSize = 15
const chunk = 5
export function listRequest(entryUrl: string, current: number, pageSize = chunk) {
  const entry = new URL(entryUrl)
  const [, site, channel] = entry.pathname.match(/^\/(\w+)\/(\w+)\/pc\/list\.html$/) ?? []
  if (!site || !channel) throw new Error('江西栏目入口不符合 /站点/栏目/pc/list.html')
  const body = new URLSearchParams({ current: String(current), pageSize: String(pageSize) })
  body.append('channelCode[]', channel)
  body.append('webSiteCode[]', site)
  return { url: new URL('/queryList', entry).href, body }
}

// 共用抓取器只暴露有限的错误信息。不得把原始异常、请求参数或响应内容写入诊断。
function failureCode(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  if (message === '网页超过大小上限') return 'response_too_large'
  if (message === '官网响应不是有效 JSON') return 'invalid_json'
  if (message === '官网请求、解码失败或超时') return 'transport_or_decode'
  if (message === '响应类型缺失或不属于文本白名单') return 'invalid_mime'
  if (/^官网 HTTP [1-5]\d{2}$/.test(message)) return 'http_' + message.slice(-3)
  return 'request_rejected'
}

const gap = columnGap()
const jiangxi: SourceAdapter = {
  sourceId: 'official-jiangxi',
  collectColumn: (column, rawCtx) => gap(async () => {
    const { sourceId, columnId, entryUrl } = column
    const ctx = politeContext(rawCtx)
    const notices = columnId === 'public-notices'
    const origin = new URL(entryUrl).origin
    const stats: AdapterColumnResult['stats'] & { listFallbacks?: { page: number; offset: number; reason: string }[] } =
      { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 }
    const result: AdapterColumnResult = { sourceId, columnId, articles: [], diagnostics: [], stats }
    const detailPath = new RegExp('^' + new URL('content/', entryUrl).pathname + 'content_\\d+\\.html$')
    const rows: ListRow[] = []
    const seen = new Set<string>()
    let total = Infinity
    pages: for (let page = 1; page <= ctx.maxPages && (page - 1) * sitePageSize < total; page++) {
      // offset 是栏目内从 0 开始的绝对位置。超限时只拆当前五条，到下一批边界恢复。
      const end = page * sitePageSize
      let size = chunk
      for (let offset = end - sitePageSize; offset < end && offset < total; ) {
        const current = offset / size + 1
        const request = listRequest(entryUrl, current, size)
        const evidence = { page, current, pageSize: size, offset }
        let data: QueryPage | undefined
        let failure = ''
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            data = (await ctx.fetchJson<QueryPage>(request.url, { method: 'POST', body: request.body, signal: ctx.signal,
              headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Referer: entryUrl } })).data
            failure = ''
            break
          } catch (error) {
            ctx.signal?.throwIfAborted()
            failure = failureCode(error)
            if (failure !== 'transport_or_decode' && !/^http_5/.test(failure)) break
          }
        }
        if (failure === 'response_too_large' && size === chunk && notices) {
          stats.listFallbacks ??= []
          stats.listFallbacks.push({ page, offset, reason: failure })
          size = 1
          continue
        }
        if (failure) {
          result.diagnostics.push({ sourceId, columnId, kind: 'column_failed', severity: 'error',
            url: auditUrl(entryUrl), message: '栏目列表抓取失败', evidence: { ...evidence, reason: failure } })
          break pages
        }
        const items = data?.data?.results
        const count = notices ? data?.data?.total : Number(data?.data?.total ?? 0)
        if (!Array.isArray(items) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 ||
            (notices && ((total !== Infinity && total !== count) || items.length !== Math.min(size, count - offset)))) {
          result.diagnostics.push({ sourceId, columnId, kind: 'unknown_template', severity: 'error',
            url: auditUrl(entryUrl), message: '江西列表结构或分页数量异常', evidence: { ...evidence, reason: 'invalid_page' } })
          break pages
        }
        total = count
        for (const hit of items) {
          const item = hit?.source
          let path: unknown
          try { path = JSON.parse(item?.urls ?? '{}')?.pc } catch { /* 下方统一拒绝 */ }
          const url = typeof path === 'string' && pageUrl(entryUrl, path, column, detailPath)
          if (!url || (notices && new URL(url).origin !== origin) || seen.has(url)) {
            if (!notices) continue
            result.diagnostics.push({ sourceId, columnId, kind: 'parse_error', severity: 'warn',
              url: auditUrl(entryUrl), message: '江西列表条目无效或重复', evidence: { ...evidence, reason: url && seen.has(url) ? 'duplicate' : 'invalid_row' } })
            continue
          }
          seen.add(url)
          rows.push({ url, title: typeof item?.title === 'string' ? item.title.replace(/\s+/g, ' ').trim() : '',
            date: typeof item?.pubDate === 'string' ? item.pubDate : '',
            publisher: normalizePublisher(typeof item?.contentSource === 'string' ? item.contentSource : '') })
        }
        if (!notices && !items.length) break pages
        offset += size
        if (offset % chunk === 0) size = chunk
      }
      result.stats.pagesFetched++
    }
    await collectDetails(column, ctx, rows, result, defaultPublisher, $ => ({
      bodyHtml: $('#zoomcon').first().html() ?? undefined,
      attachmentHtml: '',
      bodyDate: $('.xl-line-info .L > span').first().text().trim(),
    }))
    // 列表已带来源；空来源保持空串，由 keepOwnPublishers 排除（collectDetails 会回落默认机构，这里先还原）。
    for (const [i, article] of result.articles.entries()) if (article && !rows[i].publisher) article.publisher = ''
    keepOwnPublishers(result, isOwnPublisher, defaultPublisher)
    return result
  }),
}

export default jiangxi
