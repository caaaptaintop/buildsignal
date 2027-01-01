import type { AdapterContext, SourceAdapter } from '../contracts/index.js'
import { cleanDateText, htmlColumn } from './shanghai.js'

const defaultPublisher = '西安市住房和城乡建设局'

const base = htmlColumn({
  sourceId: 'official-xian',
  publisher: defaultPublisher,
  rows: '.m-lst > ul > li',
  link: 'a[href]',
  date: '> span',
  body: '#article',
  upgradeSameHostHttps: true,
  stopOnPage404: true,
  preferBodyDate: true,
  attachmentOnlyNotice: '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。',
  // 官网分页：1–10 页为 N.html，之后为 list/N.html。
  nextPage: (_, page, column) => new URL(page <= 10 ? `${page}.html` : `list/${page}.html`, column.entryUrl).href,
  detail($) {
    const spans = $('.m-txt-crm > span').map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get()
    const field = (name: RegExp) => spans.find(text => name.test(text))?.replace(name, '').trim()
    const date = field(/^发布(?:时间|日期)\s*[:：]\s*/)
    const source = field(/^(?:信息)?来源\s*[:：]\s*/) ?? ''
    return {
      title: $('h1.m-txt-tt').first().text().replace(/\s+/g, ' ').trim(),
      publisher: !source || /^(?:本站|本网|市住房和城乡建设局|市住建局)$/.test(source) ? defaultPublisher : source,
      bodyDate: date ? cleanDateText(date) : undefined,
      extraAttachments: '',
    }
  },
})

function sleep(ms: number, signal?: AbortSignal) {
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// 西安住建站点偶发 504，串行礼貌间隔并对瞬时 5xx/429/超时做退避重试。
export function createXianAdapter(options: { minIntervalMs?: number; retryDelaysMs?: number[] } = {}): SourceAdapter {
  const minIntervalMs = options.minIntervalMs ?? 500
  const retryDelaysMs = options.retryDelaysMs ?? [1000, 2500, 5000]
  return {
    sourceId: base.sourceId,
    collectColumn(column, ctx) {
      let gate = Promise.resolve()
      let lastStart = 0
      const runSerialized = async <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
        const prev = gate
        let release!: () => void
        gate = new Promise<void>(r => { release = r })
        try {
          await prev
          const gap = lastStart ? minIntervalMs - (Date.now() - lastStart) : 0
          if (gap > 0) await sleep(gap, signal)
          lastStart = Date.now()
          return await fn()
        } finally {
          release()
        }
      }
      const fetchHtml: AdapterContext['fetchHtml'] = async (url, opts) => {
        const signal = opts?.signal ?? ctx.signal
        for (let attempt = 0; ; attempt++) {
          try {
            return await runSerialized(() => ctx.fetchHtml(url, opts), signal)
          } catch (error) {
            if (signal?.aborted || attempt >= retryDelaysMs.length
              || !(error instanceof Error && /(?:\b(?:429|502|503|504)\b|超时)/.test(error.message))) {
              throw error
            }
            await sleep(retryDelaysMs[attempt], signal)
          }
        }
      }
      return base.collectColumn(column, { ...ctx, fetchHtml })
    },
  }
}

export default createXianAdapter()
