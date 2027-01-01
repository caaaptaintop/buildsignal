import { setTimeout as delay } from 'node:timers/promises'
import { load, type CheerioAPI } from 'cheerio'
import type { AdapterColumnResult, AdapterContext, ColumnDefinition, SourceAdapter } from '../contracts/index.js'
import { normalizePublicationDate } from '../shared/date.js'
import { canonicalizeUrl } from '../shared/url.js'
import { collectDetails, pageUrl, type ListRow } from './beijing.js'

const articlePath = /\/(?!index(?:_\d+)?\.s?html?$)[^/]+\.s?html?$/i
const pageSize = 17
// 天津连续请求曾触发全站循环 302。列表与四个详情线程按同一时钟错峰启动。
const requestSpacingMs = 12_000
let nextRequestAt = 0

function literalValue(value: string) {
  const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }
  return value.replace(/\\(?:u([\da-f]{4})|x([\da-f]{2})|(["'\\/nrtbf]))/gi,
    (_, u, x, c) => c ? escapes[c] ?? c : String.fromCharCode(parseInt(u ?? x, 16)))
}

function noticeRows($: CheerioAPI, base: string, column: ColumnDefinition, limit: number) {
  const items = new Map<string, ListRow>()
  const pushed: ListRow[] = []
  // 只接受字符串值组成的扁平对象。注释和字符串里的示例声明、push 都跳过。
  const statement = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|\bvar\s+(item_\d+)\s*=\s*\{|\ballData\s*\.\s*push\s*\(\s*(item_\d+)\s*\)/g
  const field = /\s*(?:"(\w+)"|'(\w+)'|(\w+))\s*:\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)')\s*(,\s*}|[,}])/gy
  for (const node of $('script:not([src])').toArray()) {
    const script = $(node).text()
    if (!script.includes('item_')) continue
    let match: RegExpExecArray | null
    while ((match = statement.exec(script))) {
      if (match[2]) {
        const row = items.get(match[2])
        if (row) pushed.push(row)
      }
      if (!match[1]) continue
      const id = match[1]
      items.delete(id)
      field.lastIndex = statement.lastIndex
      const values = new Map<string, string>()
      let pair: RegExpExecArray | null
      while ((pair = field.exec(script))) {
        values.set(pair[1] ?? pair[2] ?? pair[3], literalValue(pair[4] ?? pair[5]).trim())
        statement.lastIndex = field.lastIndex
        if (pair[6] === ',') continue
        const url = pageUrl(base, values.get('url') ?? '', column, articlePath)
        const title = values.get('title')
        if (title && url) items.set(id, { url, title, date: values.get('doctime') ?? '', fileNum: values.get('fileNum') })
        break
      }
    }
  }
  // 客户端切片前按发布日期稳定排序，置顶旧文和重复 URL 均不占用新公告名额。
  const ordered = pushed.map(row => ({ row, day: normalizePublicationDate(row.date) ?? '' }))
    .sort((a, b) => b.day.localeCompare(a.day))
  const window = new Map<string, ListRow>()
  for (const { row } of ordered) {
    const key = canonicalizeUrl(row.url)
    if (!window.has(key)) window.set(key, row)
    if (window.size === limit) break
  }
  return [...window.values()]
}

const tianjin: SourceAdapter = {
  sourceId: 'official-tianjin',
  async collectColumn(column, context) {
    const { sourceId, columnId, entryUrl } = column
    if (!column.enabled || !['normative', 'interpretations', 'notices'].includes(columnId)) {
      throw new Error('天津栏目未启用或不匹配')
    }
    const result: AdapterColumnResult = { sourceId, columnId, articles: [], diagnostics: [],
      stats: { pagesFetched: 0, listItemsFound: 0, detailPagesFetched: 0 } }
    const ctx: AdapterContext = { ...context, async fetchHtml(url, options) {
      const now = Date.now()
      const start = Math.max(now, nextRequestAt)
      nextRequestAt = start + requestSpacingMs
      if (start > now) await delay(start - now, undefined, { signal: context.signal })
      return context.fetchHtml(url, options)
    } }
    const rows = new Map<string, ListRow>()
    for (let page = 1; page <= ctx.maxPages; page++) {
      const url = page === 1 ? entryUrl : new URL('index_' + (page - 1) + '.html', entryUrl).href
      let doc
      try { doc = await ctx.fetchHtml(url, { signal: ctx.signal, allow404: page > 1 }) }
      catch (error) {
        if (page === 1 || ctx.signal?.aborted) throw error
        if (!(error instanceof Error && /\b404\b/.test(error.message))) {
          result.diagnostics.push({ sourceId, columnId, severity: 'warn', kind: 'parse_error', url,
            message: '天津列表分页抓取失败，本栏保留已获取条目', evidence: { page } })
        }
        break
      }
      result.stats.pagesFetched++
      const $ = load(doc.html)
      if (columnId === 'notices') {
        const selected = noticeRows($, doc.url, column, ctx.maxPages * pageSize)
        if (!selected.length) throw new Error('天津通知公告入口未提取到公告')
        for (const row of selected) rows.set(canonicalizeUrl(row.url), row)
        break
      }
      const before = rows.size
      $('ul.pub-list > li').each((_, li) => {
        const row = $(li)
        const a = row.children('a.moverflow[href]').first()
        const detail = pageUrl(doc.url, a.attr('href') ?? '', column, articlePath)
        const title = (a.attr('title') || a.text()).trim()
        if (!detail || !title) return
        const key = canonicalizeUrl(detail)
        if (!rows.has(key)) rows.set(key, { url: detail, title, date: row.children('span.right').text().trim() })
      })
      if (page === 1 && !rows.size && !$('ul.pub-list').length) throw new Error('未识别天津文章列表')
      if (rows.size === before) break
    }
    return collectDetails(column, ctx, [...rows.values()], result, '天津市住房和城乡建设委员会', $ => {
      const editor = '.trs_editor_view.TRS_UEDITOR'
      const policy = '.article_content.xl-zw-info'
      const detail = '#detail > .detail-content'
      const selectors = columnId === 'normative' ? [policy + ' > ' + editor, policy, detail, editor]
        : [detail + ' ' + editor, detail, policy, editor]
      const bodyHtml = selectors.map(s => $(s).first().html()).find(html => html !== null) ?? undefined
      const extra = $('.detaile-box > ul').filter((_, el) => /^附件\s*[:：]?$/.test($(el).prev().text().trim()))
      const emptyNoticeTitle = columnId === 'notices' && $(detail).length === 1 && !$(detail).children().length &&
        !$(detail).text().trim() && bodyHtml === $(detail).html()
        ? $('title').text().split('_')[0].trim() : undefined
      return { bodyHtml, emptyNoticeTitle, attachmentHtml: $('ul.qt-attachments-list').add(extra).toString(),
        bodyDate: $('.news-details > span').map((_, el) => $(el).text().trim()).get().find(s => /^时间\s*[:：]/.test(s)),
      }
    })
  },
}
export default tianjin
