import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSafeFetcher, TransportFailure } from '../../src/shared/http.js'

afterEach(() => vi.unstubAllGlobals())

describe('HTTP 故障精准分类与重试止损', () => {
  it.each([
    ['CERT_HAS_EXPIRED', 'tls_cert_expired'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'tls_cert_invalid'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'tls_cert_invalid'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls_cert_invalid'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'tls_cert_invalid'],
  ])('TLS 证书错误 %s 分类为 tls/%s 并立即终止重试（0 次多余请求）', async (code, expectedReason) => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('tls error'), { code }) })
    })
    vi.stubGlobal('fetch', fetchMock)
    const fetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 2, retryDelayMs: 0 })
    await expect(fetcher.fetchHtml('https://a.gov.cn/list')).rejects.toThrow('TLS 证书')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetcher.failures()).toMatchObject({ fatal: 'tls', fatalReason: expectedReason, pending: [] })
  })

  it('覆盖非标 5xx（520/521/599），瞬态恢复后不污染 fatal/fatalReason', async () => {
    let hits = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      hits++
      if (hits === 1) return new Response('waf', { status: 521, headers: { 'content-type': 'text/html' } })
      if (hits === 2) return new Response('cf', { status: 520, headers: { 'content-type': 'text/html' } })
      return new Response('ok', { status: 200, headers: { 'content-type': 'text/html' } })
    }))
    const fetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 2, retryDelayMs: 0 })
    expect((await fetcher.fetchHtml('https://a.gov.cn/page')).html).toBe('ok')
    expect(hits).toBe(3)
    expect(fetcher.failures()).toEqual({ fatal: undefined, oversized: 0, pending: [] })

    vi.stubGlobal('fetch', vi.fn(async () => new Response('err', { status: 599, headers: { 'content-type': 'text/html' } })))
    const failFetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 1, retryDelayMs: 0 })
    await expect(failFetcher.fetchHtml('https://a.gov.cn/page')).rejects.toBeInstanceOf(TransportFailure)
    expect(failFetcher.failures().pending).toEqual([{ url: 'https://a.gov.cn/page', code: 'http_599' }])
    expect(failFetcher.failures().fatal).toBeUndefined()
  })

  it('穿透 AggregateError.errors[0].code 与 cause.cause.code 并支持 ECONNABORTED/EPROTO/ENETDOWN', async () => {
    for (const code of ['ECONNABORTED', 'EPROTO', 'ENETDOWN']) {
      let calls = 0
      vi.stubGlobal('fetch', vi.fn(async () => {
        calls++
        if (calls === 1) {
          throw new TypeError('fetch failed', {
            cause: { cause: Object.assign(new Error('net'), { code }) },
          })
        }
        return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } })
      }))
      const f = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 1, retryDelayMs: 0 })
      expect((await f.fetchHtml('https://a.gov.cn/a')).html).toBe('ok')
      expect(calls).toBe(2)
      expect(f.failures()).toEqual({ fatal: undefined, oversized: 0, pending: [] })
    }

    const aggMock = vi.fn(async () => {
      throw new TypeError('fetch failed', {
        cause: new AggregateError([Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })], 'AggregateError'),
      })
    })
    vi.stubGlobal('fetch', aggMock)
    const aggFetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 1, retryDelayMs: 0 })
    await expect(aggFetcher.fetchHtml('https://a.gov.cn/agg')).rejects.toBeInstanceOf(TransportFailure)
    expect(aggMock).toHaveBeenCalledTimes(2)
    expect(aggFetcher.failures().pending).toEqual([{ url: 'https://a.gov.cn/agg', code: 'ECONNREFUSED' }])
  })

  it('确定性错误（缺少正文/解码失败/无效参数）立即停止重试并保留脱敏诊断码', async () => {
    const emptyMock = vi.fn(async () => new Response(null, { status: 200, headers: { 'content-type': 'text/html' } }))
    vi.stubGlobal('fetch', emptyMock)
    const emptyFetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 2, retryDelayMs: 0 })
    await expect(emptyFetcher.fetchHtml('https://a.gov.cn/empty')).rejects.toThrow('官网响应缺少正文')
    expect(emptyMock).toHaveBeenCalledTimes(1)
    expect(emptyFetcher.failures()).toMatchObject({ fatal: 'data', fatalReason: 'empty_body' })

    const errMock = vi.fn(async () => { throw Object.assign(new TypeError('bad url'), { code: 'ERR_INVALID_URL' }) })
    vi.stubGlobal('fetch', errMock)
    const errFetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 2, retryDelayMs: 0 })
    await expect(errFetcher.fetchHtml('https://a.gov.cn/bad')).rejects.toThrow('官网请求、解码失败或超时')
    expect(errMock).toHaveBeenCalledTimes(1)
    expect(errFetcher.failures()).toMatchObject({ fatal: 'unknown', fatalReason: 'ERR_INVALID_URL' })
  })

  it('AggregateError 中排在 ECONNRESET 之后的 TLS 证书错误仍享有最高优先级并立即停试', async () => {
    const aggCert = vi.fn(async () => {
      throw new TypeError('fetch failed', {
        cause: new AggregateError([
          Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
          Object.assign(new Error('expired'), { code: 'CERT_HAS_EXPIRED' }),
        ], 'AggregateError'),
      })
    })
    vi.stubGlobal('fetch', aggCert)
    const fetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 2, retryDelayMs: 0 })
    await expect(fetcher.fetchHtml('https://a.gov.cn/list')).rejects.toThrow('TLS 证书')
    expect(aggCert).toHaveBeenCalledTimes(1)
    expect(fetcher.failures()).toMatchObject({ fatal: 'tls', fatalReason: 'tls_cert_expired', pending: [] })
  })

  it('严禁 HTTPS 重定向或 HTTPS 栏目降级到 HTTP，保留 http:// 入口例外', async () => {
    const redirMock = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://a.gov.cn/list' } }))
    vi.stubGlobal('fetch', redirMock)
    const f = createSafeFetcher({ allowedHosts: ['a.gov.cn'], entryUrl: 'https://a.gov.cn/list', retries: 2, retryDelayMs: 0 })
    await expect(f.fetchHtml('https://a.gov.cn/list')).rejects.toThrow('降级')
    expect(redirMock).toHaveBeenCalledTimes(1)
    expect(f.failures()).toMatchObject({ fatal: 'policy', fatalReason: 'https_downgrade' })

    const directHttp = vi.fn(async () => new Response('ok', { headers: { 'content-type': 'text/html' } }))
    vi.stubGlobal('fetch', directHttp)
    await expect(f.fetchHtml('http://a.gov.cn/item')).rejects.toThrow('HTTP')
    expect(directHttp).not.toHaveBeenCalled()

    const sdFetcher = createSafeFetcher({ allowedHosts: ['zjt.shandong.gov.cn'], entryUrl: 'http://zjt.shandong.gov.cn/col', retries: 0 })
    expect((await sdFetcher.fetchHtml('http://zjt.shandong.gov.cn/col')).html).toBe('ok')
  })

  it('无 Content-Type 的 5xx/4xx 按状态码正确归类，不被误判为 non_text_mime', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++
      if (calls === 1) return new Response(null, { status: 599 })
      return new Response('ok', { status: 200, headers: { 'content-type': 'text/html' } })
    }))
    const f = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 1, retryDelayMs: 0 })
    expect((await f.fetchHtml('https://a.gov.cn/bare599')).html).toBe('ok')
    expect(calls).toBe(2)
    expect(f.failures()).toEqual({ fatal: undefined, oversized: 0, pending: [] })

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })))
    const f403 = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 1, retryDelayMs: 0 })
    await expect(f403.fetchHtml('https://a.gov.cn/bare403')).rejects.toThrow('403')
    expect(f403.failures()).toMatchObject({ fatal: 'policy', fatalReason: 'http_403' })
  })
})
