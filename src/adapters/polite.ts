import type { AdapterColumnResult, AdapterContext } from '../contracts/index.js'

// 测试可把 ms 置 0；生产保持同域名请求串行、间隔 ≥2 秒。
export const politeGap = { ms: 2000 }

export function politeContext(ctx: AdapterContext): AdapterContext {
  let last: Promise<unknown> = Promise.resolve()
  const queue = <T>(run: () => Promise<T>) => {
    const turn = last.then(run)
    last = turn.then(() => {}, () => {}).then(() => new Promise(resolve => setTimeout(resolve, politeGap.ms)))
    return turn
  }
  return { ...ctx, fetchHtml: (url, options) => queue(() => ctx.fetchHtml(url, options)),
    fetchJson: (url, options) => queue(() => ctx.fetchJson(url, options)) }
}

// 详情抓到后按发布机构过滤：非住建或机构缺失一律不入库；详情抓取失败的保留，交由入库校验隔离。
export function keepOwnPublishers(result: AdapterColumnResult, own: (publisher: string) => boolean, fallback: string) {
  const dropped: { url: string; publisher: string }[] = []
  result.articles = result.articles.filter(article => {
    if (article.bodyStatus === 'fetch_failed') { article.publisher ||= fallback; return true }
    if (own(article.publisher)) return true
    dropped.push({ url: article.originalUrl, publisher: article.publisher })
    return false
  })
  return dropped
}

// 同一适配器跨栏目也保持同域名间隔：上一栏最后一个请求结束后至少等 politeGap.ms 再开始下一栏。
export function columnGap() {
  let lastEnd = 0
  return async <T>(run: () => Promise<T>) => {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, lastEnd + politeGap.ms - Date.now())))
    try { return await run() } finally { lastEnd = Date.now() }
  }
}
