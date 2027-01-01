import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import iconv from 'iconv-lite'
import { afterEach, expect, it, vi } from 'vitest'
import { createSafeFetcher } from '../../src/shared/http.js'

afterEach(() => vi.unstubAllGlobals())

it('HTML 和 JSON 请求使用各自默认 Accept，大小写不同的两级覆盖不产生重复值', async () => {
  const sent: Headers[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: URL, init: RequestInit) => {
    sent.push(new Headers(init.headers))
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
  }))
  const options = { allowedHosts: ['a.gov.cn'] }
  const url = 'https://a.gov.cn/unit'
  const defaults = createSafeFetcher(options)
  await defaults.fetchHtml(url)
  await defaults.fetchJson(url)
  const custom = createSafeFetcher({ ...options, headers: { ACCEPT: 'text/plain', 'user-agent': 'source-UA' } })
  await custom.fetchJson(url)
  await custom.fetchHtml(url, { headers: { accept: 'application/xml', 'User-Agent': 'column-UA' } })
  const ua = 'CapxIntelligence/1.0 (official public information reader)'
  expect(sent.map(h => [h.get('user-agent'), h.get('accept')])).toEqual([
    [ua, 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'],
    [ua, 'application/json,text/plain,*/*'],
    ['source-UA', 'text/plain'], ['column-UA', 'application/xml'],
  ])
})

it('文本按流累计字节，5 MB 接受，多 1 字节拒绝', async () => {
  const prefix = '津'.repeat(1_666_666) // UTF-8 共 4,999,998 字节
  const transport = vi.fn()
  vi.stubGlobal('fetch', transport)
  const f = createSafeFetcher({ allowedHosts: ['a.gov.cn'] })
  for (const tail of ['ab', 'abc']) {
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(Buffer.from(prefix))
      controller.enqueue(Buffer.from(tail))
      controller.close()
    } })
    transport.mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'text/html' } }))
    const result = f.fetchHtml('https://a.gov.cn/list')
    if (tail === 'ab') expect((await result).html.length).toBe(prefix.length + 2)
    else await expect(result).rejects.toThrow('网页超过大小上限')
  }
  expect(transport).toHaveBeenCalledTimes(2)
})

it('所有已知附件及下载端点在发请求前拦截，重试不会绕过', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const f = createSafeFetcher({ allowedHosts: ['a.gov.cn'] })
  for (const path of ['a.PDF','a.doc','a.docx','a.xls','a.xlsx','a.ppt','a.pptx','a.zip','a.rar','a.7z','a.wps',
    'a.%6Ffd','data?name=form%2Epdf','downfile?id=7','download?id=2','files/3']) {
    await expect(f.fetchHtml('https://a.gov.cn/'+path)).rejects.toThrow('拦截附件')
  }
  expect(request).not.toHaveBeenCalled()
  expect(f.getAuditLog()).toHaveLength(16)
  expect(f.getAuditLog().every(r => r.blockedAsAttachment && r.status === null)).toBe(true)
})

it.each([
  ['application/octet-stream', null],['application/pdf', null],['image/png', null],
  [null, null],['text/html','attachment'],['text/plain','inline; filename="form.doc"'],
])('在响应头阶段取消流，正文读取次数为零 (%s, %s)', async (mime, disposition) => {
  const pull = vi.fn(), cancel = vi.fn()
  const headers = new Headers()
  if (mime) headers.set('content-type', mime)
  if (disposition) headers.set('content-disposition', disposition)
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), { headers })))
  const f = createSafeFetcher({ allowedHosts: ['a.gov.cn'] })
  await expect(f.fetchJson('https://a.gov.cn/unit')).rejects.toThrow()
  expect(pull).not.toHaveBeenCalled()
  expect(cancel).toHaveBeenCalledOnce()
  expect(f.getAuditLog()).toEqual([{ url:'https://a.gov.cn/unit', contentType: mime, status: 200, blockedAsAttachment: true }])
})

it('本机 HTTP 服务核验跳转逐跳拦截、编码、重试、自定义头与超时', async () => {
  const hits: string[] = []
  const server = createServer((req,res) => {
    const path = req.url!
    hits.push(path)
    if (path === '/slow') return
    if (path === '/redir' || path === '/away') {
      res.writeHead(302, { Location: path === '/redir' ? '/form.PDF' : 'https://other.invalid/a' }).end()
      return
    }
    if (path === '/retry' && hits.filter(p => p === path).length === 1) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }).end('繁忙')
      return
    }
    if (path === '/api') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ method: req.method, header: req.headers['x-column'] }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=gbk' })
    res.end(path === '/gb' ? iconv.encode('建设𠀀', 'gb18030') : '建设')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + (server.address() as AddressInfo).port
  const base = 'http://' + host
  const f = createSafeFetcher({ allowedHosts: [host], retries: 1 })
  try {
    expect((await f.fetchHtml(base+'/gb')).html).toBe('建设𠀀')
    expect((await f.fetchHtml(base+'/retry')).html).toBe('建设')
    expect((await f.fetchJson(base+'/api', { method: 'POST', headers:{ 'X-Column': 'test' }, body: 'a=1' })).data)
      .toEqual({ method: 'POST', header: 'test' })
    await expect(f.fetchHtml(base+'/redir')).rejects.toThrow('拦截附件')
    await expect(f.fetchHtml(base+'/away')).rejects.toThrow('白名单')
    const slow = createSafeFetcher({ allowedHosts: [host], timeoutMs: 60, retries: 0 })
    await expect(slow.fetchHtml(base+'/slow')).rejects.toThrow('超时')
    expect(hits).toEqual(['/gb','/retry','/retry','/api','/redir','/away','/slow'])
    expect(f.getAuditLog().map(e=>e.status)).toEqual([200,503,200,200,302,null,302,null])
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
})

it('408/429 与只读精确 POST 瞬时故障退避重试，策略阻断记录脱敏 fatalReason', async () => {
  let getHits = 0
  let postHits = 0
  vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/rl')) {
      getHits++
      if (getHits === 1) return new Response('slow down', { status: 429, headers: { 'content-type': 'text/plain' } })
      return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } })
    }
    if (url.startsWith('https://api.hunan.gov.cn/search/') && init?.method === 'POST') {
      postHits++
      if (postHits === 1) throw Object.assign(new Error('reset'), { cause: { code: 'ECONNRESET' } })
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.endsWith('/forbidden')) return new Response('denied', { status: 403, headers: { 'content-type': 'text/html' } })
    return new Response('binary', { status: 200, headers: { 'content-type': 'application/octet-stream' } })
  }))
  const f = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retryDelayMs: 0,
    allowedExactPostUrls: ['https://api.hunan.gov.cn/search/common/search/12d27704986d4b7cb6e8bf259a3f61ba'] })
  expect((await f.fetchHtml('https://a.gov.cn/rl')).html).toBe('ok')
  expect(getHits).toBe(2)
  expect((await f.fetchJson('https://api.hunan.gov.cn/search/common/search/12d27704986d4b7cb6e8bf259a3f61ba',
    { method: 'POST', body: 'page=1' })).data).toEqual({ ok: true })
  expect(postHits).toBe(2)
  expect(f.failures().pending).toEqual([])
  await expect(f.fetchHtml('https://a.gov.cn/forbidden')).rejects.toThrow('403')
  expect(f.failures()).toMatchObject({ fatal: 'policy', fatalReason: 'http_403' })
  const bin = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retryDelayMs: 0 })
  await expect(bin.fetchHtml('https://a.gov.cn/bin')).rejects.toThrow()
  expect(bin.failures()).toMatchObject({ fatal: 'policy', fatalReason: 'non_text_mime' })
})
