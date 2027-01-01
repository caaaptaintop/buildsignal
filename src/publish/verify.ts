import { createHash } from 'node:crypto'
import { load } from 'cheerio'
import type { Manifest } from './manifest.js'
import { defaultSiteBaseUrl } from '../shared/config.js'
import { m3Entries } from '../site/ai.js'
import { brandAssets, brandName, faviconPath, logoPath } from '../site/brand.js'

export interface Check { path: string; ok: boolean; status: number | null; error: string | null }
const formalHosts = new Set([new URL(defaultSiteBaseUrl).hostname])

class RedirectCheckError extends Error {
  constructor(readonly reason: string) { super(reason) }
}

function extractVerifyErrorCode(error: unknown, seen = new Set<unknown>()): string | undefined {
  if (!error || typeof error !== 'object' || seen.has(error)) return undefined
  seen.add(error)
  const e = error as { code?: unknown; cause?: unknown; errors?: unknown }
  if (typeof e.code === 'string' && e.code) return e.code
  if (e.cause !== undefined) {
    const code = extractVerifyErrorCode(e.cause, seen)
    if (code) return code
  }
  if (Array.isArray(e.errors)) {
    for (const item of e.errors) {
      const code = extractVerifyErrorCode(item, seen)
      if (code) return code
    }
  }
  return undefined
}

function sanitizeVerifyError(error: unknown): string {
  if (error instanceof RedirectCheckError) return error.reason
  if (error instanceof SyntaxError) return '响应解析失败 (invalid_json)'
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return '请求超时 (timeout)'
  const code = extractVerifyErrorCode(error)
  if (code && /^[A-Za-z0-9_.-]{1,48}$/.test(code)) return '请求失败 (' + code + ')'
  if (error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(error.name) && error.name !== 'Error') {
    return '请求或解析失败 (' + error.name + ')'
  }
  return '请求、重定向或响应解析失败'
}

function sha256(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

export async function verifyRemoteDeployment(baseUrl: string, local: Manifest, fetcher: typeof fetch = fetch,
  retryDelayMs = 5_000) {
  const { modelCallsEnabled } = local
  const base = new URL(baseUrl)
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/'
    || base.port || !(base.hostname.endsWith('.pages.dev') || formalHosts.has(base.hostname))) {
    throw new Error('核验地址须为 Pages 或正式站点的 HTTPS 根地址')
  }
  if (typeof modelCallsEnabled !== 'boolean') throw new Error('本地清单模型标记无效')
  const m3Routes = Object.entries(m3Entries).filter(([path]) => local.routes.includes(path))
  const branded = local.routes.includes(faviconPath)
  const manifestFiles = new Map(local.files.map(file => [file.path, file]))
  const expectedArticleIds = new Set(
    local.routes
      .map(path => /^articles\/([1-9]\d*)\/index\.html$/.exec(path)?.[1])
      .filter((id): id is string => id !== undefined)
      .map(Number),
  )
  const jobs: (() => Promise<Check>)[] = []
  async function check(path: string, expected: ((text: string) => boolean) | string, mismatch: string, query = ''): Promise<Check> {
    let status = null
    let error: string | null = null
    const get = (url: URL) => fetcher(url, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(20_000) })
    try {
      const url = new URL(path + query, base)
      let res = await get(url)
      // Pages 会把 /index.html 规范化为目录地址，只跟随同站点的这一种跳转。
      if ([301, 302, 307, 308].includes(res.status)) {
        const location = res.headers.get('location')
        await res.body?.cancel()
        if (!location) throw new RedirectCheckError('重定向缺少目标地址')
        if (!path.endsWith('/index.html') || new URL(location, url).href !== url.href.replace(/index\.html$/, '')) {
          throw new RedirectCheckError('不允许的重定向目标')
        }
        res = await get(new URL(location, url))
      }
      status = res.status
      const mime = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
      const readable = typeof expected === 'string' ? mime === 'image/svg+xml'
        : path.endsWith('.js') ? (mime === 'application/javascript' || mime === 'text/javascript')
        : path.endsWith('.css') ? mime === 'text/css'
        : /^(?:text\/(?:html|plain|xml|json)|application\/(?:json|xml|rss\+xml|xhtml\+xml))$/.test(mime)
      if (status !== 200 || !readable || /attachment|filename/i.test(res.headers.get('content-disposition') ?? '')) {
        await res.body?.cancel()
        error = status === 200 ? '站点资源响应类型无效' : 'HTTP ' + status
      } else {
        const matches = typeof expected === 'string' ? Buffer.from(await res.arrayBuffer()).equals(Buffer.from(expected))
          : expected(await res.text())
        if (!matches) error = mismatch
      }
    } catch (err) { error = sanitizeVerifyError(err) }
    return { path, ok: error === null, status, error }
  }
  const add = (path: string, expected: ((text: string) => boolean) | string, mismatch: string, query = '') => {
    jobs.push(() => check(path, expected, mismatch, query))
  }
  const articleRoutes = local.routes.filter(p => /^articles\/[1-9]\d*\/index\.html$/.test(p))
  const first = articleRoutes[0]
  if (local.counts.articles > 0 && !first) throw new Error('本地清单缺少首篇路由')
  const hasPage2 = local.routes.includes('page/2/index.html')
  add('/build-manifest.json', text => {
    const remote = JSON.parse(text)
    return remote?.modelCallsEnabled === modelCallsEnabled && remote.buildId === local.buildId && remote.counts?.articles === local.counts.articles
  }, 'buildId、文章数或模型标记不一致')
  add('/', text => {
    const $ = load(text)
    const hrefs = new Set($('a[href]').toArray().map(a => URL.parse($(a).attr('href')!, base)?.href))
    const linked = (path: string) => hrefs.has(new URL(path, base).href) || hrefs.has(new URL(path.replace(/index\.html$/, ''), base).href)
    const icon = $('head link[rel~="icon"]')
    const brand = $('.brand')
    const logo = brand.children('img')
    const brandText = brand.text().trim()
    const namesMatch = brandText === brandName || (brand.attr('aria-label') === brandName && brandText === brandName.replace(' · ', ' '))
    const brandMatches = branded ? namesMatch && !$('base[href]').length
      && icon.length === 1 && icon.attr('type') === 'image/svg+xml'
      && URL.parse(icon.attr('href') ?? '', base)?.href === new URL(faviconPath, base).href
      && logo.length === 1 && logo.attr('srcset') === undefined
      && URL.parse(logo.attr('src') ?? '', base)?.href === new URL(logoPath, base).href
      : text.includes('住建动态站')
    const hasArticleLink = !articleRoutes.length || articleRoutes.some(path => linked(path))
    return brandMatches && hasArticleLink && (!hasPage2 || linked('page/2/index.html')) && m3Routes.every(([path]) => linked(path))
  }, '首页标识、文章/分页链接或 M3 入口不一致')
  if (hasPage2) add('/page/2/index.html', text => text.includes('第 2 /'), '分页标识缺失')
  if (first) add('/' + first, text => text.includes('查看官网原文'), '详情缺少官网原文入口')
  const feed = manifestFiles.get('feed.xml')
  add('/feed.xml', text => {
    const channel = load(text, { xmlMode: true })('rss > channel')
    return channel.length === 1 && channel.children('item').length <= 100
      && channel.children('item').has('link').length >= Math.min(1, local.counts.articles)
      && sha256(text) === feed?.sha256
      && (!branded || channel.children('title').text() === brandName)
  }, 'RSS 频道或站名无效')
  add('/search/index.html', text => load(text)('h1').text() === '站内检索', '搜索页标识缺失')
  add('/search-index.json', text => {
    const rows = JSON.parse(text)
    return Array.isArray(rows) && rows.length === local.counts.articles
  }, '搜索索引条数不一致')
  const searchDataFile = manifestFiles.get('assets/search-data.js')
  const inBounds = (idx: unknown, len: number, allowMinusOne = false) =>
    typeof idx === 'number' && Number.isSafeInteger(idx) && (allowMinusOne ? idx >= -1 : idx >= 0) && idx < len
  const isNonNegInt = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  add('/assets/search-data.js', text => {
    if (!searchDataFile || sha256(text) !== searchDataFile.sha256) return false
    const match = /^window\.__bsSearchLoad\((\{[^\n]*\})\)\s*$/.exec(text)
    if (!match) return false
    const payload = JSON.parse(match[1]) as Record<string, unknown>
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.v !== 1) return false
    if (!['s', 'p', 't', 'dt', 'ds', 'o', 'n', 'l', 'r'].every(key => Array.isArray(payload[key]))) return false
    const s = payload.s as unknown[], p = payload.p as unknown[], t = payload.t as unknown[]
    const dt = payload.dt as unknown[], ds = payload.ds as unknown[], o = payload.o as unknown[]
    const n = payload.n as unknown[], l = payload.l as unknown[], r = payload.r as unknown[]
    if (!s.every(item => Array.isArray(item) && item.length === 3 && item.every(v => typeof v === 'string'))) return false
    if (![p, t, dt, ds, o, n, l].every(dict => dict.every(v => typeof v === 'string'))) return false
    if (r.length !== local.counts.articles) return false
    const actualIds = new Set<number>()
    const sameGroups: number[][] = []
    for (const tuple of r) {
      if (!Array.isArray(tuple) || tuple.length < 13 || tuple.length > 18) return false
      const [id, title, pi, si, publishedAt, flags, dtIdx, dsIdx, coreTracksIdx, domainTagsIdx, attCount, oi, rel] = tuple
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || actualIds.has(id)) return false
      if (typeof title !== 'string' || !title.trim()) return false
      if (!inBounds(pi, p.length) || !inBounds(si, s.length)) return false
      if (typeof publishedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(publishedAt)) return false
      if (!isNonNegInt(flags) || !inBounds(dtIdx, dt.length, true) || !inBounds(dsIdx, ds.length, true)) return false
      if (!Array.isArray(coreTracksIdx) || !coreTracksIdx.every(idx => inBounds(idx, t.length))) return false
      if (!Array.isArray(domainTagsIdx) || !domainTagsIdx.every(idx => inBounds(idx, t.length))) return false
      if (!isNonNegInt(attCount) || !inBounds(oi, o.length, true) || typeof rel !== 'string') return false
      if (tuple.length > 13 && typeof tuple[13] !== 'string') return false
      if (tuple.length > 14 && !inBounds(tuple[14], n.length, true)) return false
      if (tuple.length > 15 && !inBounds(tuple[15], l.length, true)) return false
      if (tuple.length > 16) {
        if (!Array.isArray(tuple[16]) || !tuple[16].every(v => typeof v === 'number' && Number.isSafeInteger(v) && v > 0)) return false
        sameGroups.push(tuple[16] as number[])
      }
      if (tuple.length > 17 && (!Array.isArray(tuple[17]) || !tuple[17].every(v => typeof v === 'string'))) return false
      actualIds.add(id)
    }
    if (actualIds.size !== expectedArticleIds.size || ![...expectedArticleIds].every(id => actualIds.has(id))) return false
    return sameGroups.every(group => group.every(refId => actualIds.has(refId)))
  }, '前端搜索数据包校验失败', searchDataFile ? '?v=' + searchDataFile.sha256 : '')
  for (const assetPath of ['assets/search.js', 'assets/site.js', 'assets/style.css'] as const) {
    const file = manifestFiles.get(assetPath)
    if (file) add('/' + assetPath, text => sha256(text) === file.sha256, '前端静态资源校验失败', '?v=' + file.sha256.slice(0, 16))
  }
  const aboutFile = manifestFiles.get('about/index.html')
  if (aboutFile) {
    add('/about/index.html', text => sha256(text) === aboutFile.sha256 && load(text)('h1').text().trim().length > 0, '关于页标识或哈希不一致')
  }
  for (const feedPath of ['featured/feed.xml', 'daily/feed.xml'] as const) {
    const file = manifestFiles.get(feedPath)
    if (file) {
      add('/' + feedPath, text => {
        const channel = load(text, { xmlMode: true })('rss > channel')
        return channel.length === 1 && channel.children('item').length <= 100
          && sha256(text) === file.sha256
          && channel.children('title').text().trim().length > 0
      }, '子频道 RSS 校验失败')
    }
  }
  if (branded) {
    for (const [path, svg] of brandAssets) add('/' + path, svg, '品牌 SVG 内容不一致')
  }
  for (const [path, heading] of m3Routes) {
    add('/' + path, text => load(text)('h1').text().trim() === heading, 'M3 页面标识缺失')
  }
  const final: Check[] = Array(jobs.length)
  let pending = jobs.map((job, index) => ({ job, index }))
  for (let round = 0; round < 3 && pending.length; round++) {
    const results = await Promise.all(pending.map(({ job }) => job()))
    const failed: { job: () => Promise<Check>; index: number }[] = []
    results.forEach((result, i) => {
      const index = pending[i].index
      final[index] = result
      if (!result.ok) failed.push(pending[i])
    })
    pending = failed
    if (pending.length && round < 2) await new Promise(resolve => setTimeout(resolve, retryDelayMs))
  }
  return { modelCallsEnabled, verified: final.every(c => c.ok), checks: final }
}
