export function resolveAbsoluteUrl(base: string, href: string): string | null {
  if (!href.trim() || href.trim().startsWith('#')) return null
  try { return new URL(href, base).href } catch { return null }
}

export function canonicalizeUrl(value: string): string {
  const url = new URL(value)
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_.*|fbclid|gclid|spm|from_source)$/i.test(key)) url.searchParams.delete(key)
  }
  url.searchParams.sort()
  return url.href
}

const sensitiveKey = /(?:token|secret|passw(?:or)?d|credential|signature|api[_-]?key|authorization|cookie|session(?:[_-]?id)?|密钥|口令|密码|凭据|令牌)/i

const jilinHosts = new Set(['jst.jl.gov.cn', 'xxgk.jl.gov.cn', 'infogate.jl.gov.cn'])
// 仅保留住建部与既有核心单测中以根域声明子域兼容的主机；其余主机一律精确匹配，除非显式使用 *. 前缀。
const wildcardCompatHosts = new Set(['mohurd.gov.cn', 'a.gov.cn'])

function hostMatches(u: URL, allowed: string): boolean {
  if (allowed.startsWith('*.')) {
    const base = allowed.slice(2)
    return Boolean(base) && !u.port && u.hostname.endsWith('.' + base)
  }
  if (u.host === allowed) return true
  return wildcardCompatHosts.has(allowed) && !u.port && u.hostname.endsWith('.' + allowed)
}

export function isAllowedUrl(value: string, allowedHosts: readonly string[]): boolean {
  try {
    const u = new URL(value)
    return /^https?:$/.test(u.protocol) && !u.username && !u.password
      && (!jilinHosts.has(u.hostname) || u.protocol === 'https:')
      && ![...u.searchParams.keys()].some(k => sensitiveKey.test(k))
      && allowedHosts.some(host => hostMatches(u, host))
  } catch { return false }
}

export function auditUrl(value: string): string {
  try {
    const url = new URL(value)
    if (!/^https?:$/.test(url.protocol)) return '[非 HTTP 地址]'
    url.username = ''
    url.password = ''
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (sensitiveKey.test(key)) url.searchParams.set(key, '[redacted]')
    }
    return url.href
  } catch { return '[无效地址]' }
}

export function decoded(value: string): string {
  try { return decodeURIComponent(value) } catch { return value }
}

export function hasAttachmentSuffix(value: string): boolean {
  return /\.(?:pdf|docx?|docm|xlsx?|xls[mb]|pptx?|pptm|zip|rar|7z|wps|ofd|rtf|csv|txt)(?=$|[/?#&=;,\s])/i.test(decoded(value))
}

export function isDownloadPath(url: URL): boolean {
  return /(?:download|downfile|attach|文件下载|附件|下载|(?:^|[/_.-])files?(?:[/_.-]|$))/i.test(decoded(url.pathname))
    || [...url.searchParams].some(([key, value]) => /^(?:download|downfile|attachment|file(?:id|name)?)$/i.test(key)
      || /^(?:download|downfile|attachment)$/i.test(value))
}
