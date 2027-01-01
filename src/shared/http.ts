import { constants } from 'node:crypto'
import { Agent } from 'undici'
import type { AdapterContext, FetchOptions } from '../contracts/index.js'
import { isModelCallsEnabled } from './config.js'
import { auditUrl, hasAttachmentSuffix, isAllowedUrl, isDownloadPath } from './url.js'

export interface HttpAuditEntry {
  url: string
  status: number | null
  contentType: string | null
  blockedAsAttachment: boolean
}

const maxBytes = 5_000_000
const htmlAccept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
const jsonAccept = 'application/json,text/plain,*/*'
// 该站双证书网关在 TLS 1.3 下发国密根证书链（Node 不信任），TLS 1.2 下发标准 RSA 链；仅此精确域名限定 TLS 1.2，证书校验保持默认严格
const tls12Agent = new Agent({ connect: { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' } })
// 江西住建不支持 TLS 1.3 且缺 RFC5746 安全重协商：仅此精确域名限定 TLS 1.2 并允许旧式重协商，证书与主机名校验保持默认严格
const jiangxiAgent = new Agent({ connect: { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT } })
// 湖南住建在协商到 X448 时返回坏 ECPOINT：仅 zjt.hunan.gov.cn 与湖南通知公告精确 HTTPS POST 列表接口限定 ECDH 曲线，
// 证书、主机名与重定向逐跳校验保持默认严格，不扩展子域或详情附件权限。
const hunanAgent = new Agent({ connect: { ecdhCurve: 'X25519:P-256:P-384' } })
export const jilinListEndpoint = 'https://infogate.jl.gov.cn/govsearch/jsonp/zf_jd_list.jsp'
export const hunanNoticesSearchUrl = 'https://api.hunan.gov.cn/search/common/search/12d27704986d4b7cb6e8bf259a3f61ba'
const hostAgents: Record<string, Agent> = { 'zjt.xizang.gov.cn': tls12Agent, 'zjt.jiangxi.gov.cn': jiangxiAgent, 'zjt.hunan.gov.cn': hunanAgent }

export function isHunanNoticesSearchPost(url: URL, method = 'GET'): boolean {
  return method === 'POST' && url.protocol === 'https:' && url.host === 'api.hunan.gov.cn'
    && url.origin + url.pathname === hunanNoticesSearchUrl && !url.username && !url.password && !url.search
}

function isAllowedExactHttpsPost(value: string, allowedExactPostUrls?: readonly string[]): boolean {
  if (!allowedExactPostUrls?.length) return false
  try {
    const u = new URL(value)
    return u.protocol === 'https:' && !u.username && !u.password && !u.search
      && allowedExactPostUrls.includes(u.origin + u.pathname)
  } catch { return false }
}

export function dispatcherFor(target: string | URL, method = 'GET'): Agent | undefined {
  if (typeof target === 'string') {
    if (Object.hasOwn(hostAgents, target)) return hostAgents[target]
    try {
      const parsed = new URL(target)
      if (isHunanNoticesSearchPost(parsed, method)) return hunanAgent
      return Object.hasOwn(hostAgents, parsed.hostname) ? hostAgents[parsed.hostname] : undefined
    } catch { return undefined }
  }
  if (isHunanNoticesSearchPost(target, method)) return hunanAgent
  return Object.hasOwn(hostAgents, target.hostname) ? hostAgents[target.hostname] : undefined
}
class PolicyError extends Error {
  constructor(message: string, readonly reason?: string) { super(message) }
}
class DataError extends Error {
  constructor(message: string, readonly reason: string) { super(message) }
}
class RetryableError extends Error {}
export class TransportFailure extends Error {
  constructor(readonly reason: string, message: string) { super(message) }
}
const networkCodes = new Set(['ECONNRESET','ECONNREFUSED','ECONNABORTED','ETIMEDOUT','EAI_AGAIN','EHOSTUNREACH','ENETUNREACH',
  'ENETDOWN','ENOTFOUND','EPIPE','EPROTO','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET',
  'UND_ERR_RESPONSE_STATUS_CODE','ERR_TLS_HANDSHAKE_TIMEOUT'])
const tlsCertInvalidCodes = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_NOT_YET_VALID',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_REVOKED',
  'CERT_UNTRUSTED',
])
function collectErrorCodes(error: unknown, seen = new Set<unknown>(), out: string[] = []): string[] {
  if (!error || typeof error !== 'object' || seen.has(error)) return out
  seen.add(error)
  const e = error as { code?: unknown; cause?: unknown; errors?: unknown }
  if (typeof e.code === 'string' && e.code) out.push(e.code)
  if (e.cause !== undefined) collectErrorCodes(e.cause, seen, out)
  if (Array.isArray(e.errors)) {
    for (const item of e.errors) collectErrorCodes(item, seen, out)
  }
  return out
}
function extractErrorCode(error: unknown): string | undefined {
  const codes = collectErrorCodes(error)
  if (!codes.length) return undefined
  const expired = codes.find(code => tlsCertReason(code) === 'tls_cert_expired')
  if (expired) return expired
  const invalid = codes.find(code => tlsCertReason(code) === 'tls_cert_invalid')
  if (invalid) return invalid
  return codes[0]
}
function tlsCertReason(code: string | undefined): 'tls_cert_expired' | 'tls_cert_invalid' | undefined {
  if (!code) return undefined
  if (code === 'CERT_HAS_EXPIRED') return 'tls_cert_expired'
  if (tlsCertInvalidCodes.has(code)
    || (/^(?:ERR_SSL_|ERR_TLS_|CERT_|UNABLE_TO_VERIFY|DEPTH_ZERO|SELF_SIGNED)/.test(code) && /CERT|VERIFY|SELF_SIGNED|DEPTH/.test(code))) {
    return 'tls_cert_invalid'
  }
  return undefined
}
function sanitizeDiagnosticCode(code: string | undefined, error: unknown): string {
  if (code && /^[A-Za-z0-9_.-]{1,64}$/.test(code)) return code
  if (error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(error.name) && error.name !== 'Error') return error.name
  return 'unexpected_error'
}
function transient(error: unknown, deadline: AbortSignal) {
  if (error instanceof RetryableError && /^官网 HTTP (?:408|429|5\d\d)$/.test(error.message)) return 'http_' + error.message.slice(-3)
  if (!(error instanceof Error) || error instanceof PolicyError || error instanceof DataError) return
  if (deadline.aborted && (error === deadline.reason || error.name === 'AbortError' || error.name === 'TimeoutError')) return 'timeout'
  const code = extractErrorCode(error)
  if (!code || tlsCertReason(code)) return
  if (networkCodes.has(code)) return code
  if (/^(?:ERR_SSL_|ERR_TLS_)/.test(code) && !/CERT|VERIFY|SELF_SIGNED|DEPTH/.test(code)) return code
}

async function waitRetry(ms: number, signals: AbortSignal[]) {
  if (ms <= 0) return
  const signal = signals.length ? AbortSignal.any(signals) : undefined
  signal?.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal!.reason) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}


async function readText(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw new DataError('官网响应缺少正文', 'empty_body')
  const parts: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) {
        await reader.cancel()
        throw new PolicyError('网页超过大小上限', 'response_too_large')
      }
      parts.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = Buffer.concat(parts, size)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch {
    try { return new TextDecoder('gb18030', { fatal: true }).decode(bytes) }
    catch { throw new DataError('官网响应解码失败', 'decode_failed') }
  }
}

export function createSafeFetcher(options: {
  allowedHosts: readonly string[]
  entryUrl?: string
  listEndpoint?: string
  allowedExactPostUrls?: readonly string[]
  timeoutMs?: number
  retries?: number
  retryDelayMs?: number
  headers?: Record<string, string>
  signal?: AbortSignal
}) {
  isModelCallsEnabled()
  const requireHttps = options.entryUrl ? URL.parse(options.entryUrl)?.protocol === 'https:' : false
  const retryLimit = options.retries ?? 2
  const retryDelayMs = options.retryDelayMs ?? 800
  if (!Number.isSafeInteger(retryLimit) || retryLimit < 0) throw new Error('重试次数需要非负整数')
  const audit: HttpAuditEntry[] = []
  // Adapters can catch errors or repeat POSTs. Only a successful identical logical request clears a transport failure.
  const failed = new Map<string,{url:string;code:string}>()
  let oversized=0
  let fatal: 'policy'|'data'|'tls'|'unknown'|undefined
  let fatalReason: string | undefined

  async function request(initialUrl: string, accept: string, opts: FetchOptions = {}) {
    const headers = new Headers({
      'User-Agent': 'CapxIntelligence/1.0 (official public information reader)',
      Accept: accept,
    })
    for (const overrides of [options.headers, opts.headers]) {
      for (const [name, value] of Object.entries(overrides ?? {})) headers.set(name, value)
    }
    const method = opts.method ?? 'GET'
    const key = JSON.stringify([method,initialUrl,String(opts.body ?? '')])
    const isReadOnlyExactPost = !opts.list && method === 'POST' && isAllowedExactHttpsPost(initialUrl, options.allowedExactPostUrls)
    const retries = method === 'GET' ? retryLimit : isReadOnlyExactPost ? Math.min(retryLimit, 1) : 0
    for (let attempt = 0; ; attempt++) {
      const deadline = AbortSignal.timeout(options.timeoutMs ?? 15000)
      const signals = [deadline, options.signal, opts.signal].filter(s => s !== undefined)
      const signal = AbortSignal.any(signals)
      let current = initialUrl
      let nextMethod = method
      try {
        for (let hop = 0; hop <= 5; hop++) {
          signal.throwIfAborted()
          const entry: HttpAuditEntry = { url: auditUrl(current), status: null, contentType: null, blockedAsAttachment: false }
          audit.push(entry)
          const target = opts.list ? URL.parse(current) : null
          const hostAllowed = opts.list
            ? options.listEndpoint === jilinListEndpoint && method === 'GET' && target
              && target.origin + target.pathname === jilinListEndpoint && isAllowedUrl(current, ['infogate.jl.gov.cn'])
            : isAllowedUrl(current, options.allowedHosts)
          // 精确列表 POST 只允许首跳直发，拒绝任何跳入重定向；首跳若返回 3xx 跳出重定向，立即取消响应流并拒绝。
          const exactPostAllowed = !opts.list && hop === 0 && nextMethod === 'POST' && isAllowedExactHttpsPost(current, options.allowedExactPostUrls)
          if (!hostAllowed && !exactPostAllowed) throw new PolicyError('请求地址超出白名单', 'redirect_host')
          const u = new URL(current)
          if (requireHttps && u.protocol === 'http:') {
            throw new PolicyError('禁止 HTTPS 栏目使用 HTTP 地址', 'https_downgrade')
          }
          if (hasAttachmentSuffix(u.pathname + u.search) || isDownloadPath(u)) {
            entry.blockedAsAttachment = true
            throw new PolicyError('请求前拦截附件地址', 'attachment_url')
          }
          const dispatcher = hop === 0 ? dispatcherFor(u, nextMethod) : dispatcherFor(u.hostname)
          const response = await fetch(u, {
            method: nextMethod, headers,
            body: nextMethod === 'GET' ? undefined : opts.body,
            redirect: 'manual', credentials: 'omit', signal,
            ...(dispatcher && { dispatcher }),
          })
          entry.status = response.status
          const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
          entry.contentType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime) ? mime : null
          const disposition = response.headers.get('content-disposition') ?? ''
          if (/\battachment\b|\bfilename\*?\s*=/i.test(disposition)) {
            entry.blockedAsAttachment = true
            await response.body?.cancel()
            throw new PolicyError('响应头标记为附件', 'attachment_header')
          }
          if ([301, 302, 303, 307, 308].includes(response.status)) {
            await response.body?.cancel()
            if (exactPostAllowed) throw new PolicyError('精确 POST 接口不允许重定向', 'exact_post_redirect')
            const location = response.headers.get('location')
            if (!location) throw new PolicyError('重定向缺少目标地址', 'redirect_location')
            const nextUrl = new URL(location, u)
            if (u.protocol === 'https:' && nextUrl.protocol === 'http:') {
              throw new PolicyError('禁止 HTTPS 重定向降级为 HTTP', 'https_downgrade')
            }
            current = nextUrl.href
            if ([301, 302, 303].includes(response.status)) nextMethod = 'GET'
            continue
          }
          if (opts.allow404 && response.status === 404) {
            await response.body?.cancel()
            throw new PolicyError('官网 HTTP 404', 'http_404')
          }
          if (!response.ok) {
            await response.body?.cancel()
            const message = '官网 HTTP ' + response.status
            if (response.status === 408 || response.status === 429 || response.status >= 500) throw new RetryableError(message)
            throw new PolicyError(message, 'http_' + response.status)
          }
          const textMime = /^(?:text\/(?:html|plain|xml|json)|application\/(?:json|xml|[a-z\d.+-]+\+(?:json|xml)))$/.test(mime)
          if (!textMime) {
            entry.blockedAsAttachment = true
            await response.body?.cancel()
            throw new PolicyError('响应类型缺失或不属于文本白名单', 'non_text_mime')
          }
          const html = await readText(response)
          failed.delete(key)
          return { url: u.href, html }
        }
        throw new PolicyError('重定向次数超限', 'redirect_limit')
      } catch (error) {
        const callerAborted = Boolean(options.signal?.aborted || opts.signal?.aborted)
        const reason = callerAborted ? undefined : transient(error, deadline)
        if (reason) {
          if (attempt >= retries) {
            const message = error instanceof RetryableError ? error.message : '官网请求、解码失败或超时'
            failed.set(key, { url: opts.detailUrl ?? initialUrl, code: reason })
            throw new TransportFailure(reason, message)
          }
          const cancelSignals = [options.signal, opts.signal].filter((s): s is AbortSignal => s !== undefined)
          await waitRetry(retryDelayMs * (attempt + 1), cancelSignals)
          continue
        }
        // 非瞬态（确定性）错误立即终止重试，仅在最终失败退出 request() 时记录 fatal/fatalReason。
        if (error instanceof PolicyError) {
          if (error.message === '网页超过大小上限') oversized++
          // 单条死链或跳往外站只影响该条，由闸门按原文地址核对；列表自身失败仍会隔离整栏。
          else if (opts.allow404 && error.reason === 'http_404') failed.delete(key)
          else if (/^(?:http_404|http_410|redirect_host)$/.test(error.reason ?? '')) {
            failed.set(key, { url: opts.detailUrl ?? initialUrl, code: error.reason! })
          } else {
            fatal = 'policy'
            fatalReason ??= error.reason ?? 'policy'
          }
          throw error
        }
        if (callerAborted) {
          fatal = 'unknown'
          fatalReason ??= 'aborted'
          throw error
        }
        if (error instanceof DataError) {
          fatal = 'data'
          fatalReason ??= error.reason
          throw new Error(error.message)
        }
        const code = extractErrorCode(error)
        const certReason = tlsCertReason(code)
        if (certReason) {
          fatal = 'tls'
          fatalReason ??= certReason
          throw new Error(certReason === 'tls_cert_expired' ? '官网 TLS 证书已过期' : '官网 TLS 证书无效')
        }
        fatal = code && /^(?:ERR_SSL_|ERR_TLS_)/.test(code) ? 'tls' : 'unknown'
        fatalReason ??= sanitizeDiagnosticCode(code, error)
        throw new Error(error instanceof RetryableError ? error.message : '官网请求、解码失败或超时')
      }
    }
  }

  const fetchHtml: AdapterContext['fetchHtml'] = (url, opts) => request(url, htmlAccept, opts)
  const fetchJson: AdapterContext['fetchJson'] = async <T>(url: string, opts?: FetchOptions) => {
    const doc = await request(url, jsonAccept, opts)
    try { return { url: doc.url, data: JSON.parse(doc.html) as T } }
    catch { fatal='data'; fatalReason ??= 'invalid_json'; throw new Error('官网响应不是有效 JSON') }
  }
  return { fetchHtml, fetchJson, failures: () => ({fatal, ...(fatalReason ? { fatalReason } : {}), oversized, pending:[...failed.values()]}), getAuditLog: () => audit.map(entry => ({ ...entry })) }
}
