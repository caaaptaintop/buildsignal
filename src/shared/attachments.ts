import { load } from 'cheerio'
import type { AttachmentLink } from '../contracts/index.js'
import { auditUrl, canonicalizeUrl, decoded, hasAttachmentSuffix, isAllowedUrl, isDownloadPath, resolveAbsoluteUrl } from './url.js'

function staticAnchors(script: string): string[] {
  const parts: string[] = []
  // 仅接受赋给 hasFJ 或传给 write 的完整字符串字面量。动态拼接不能产生链接。
  const literals = /(?:\bhasFJ\s*=|\bdocument\s*\.\s*write(?:ln)?\s*\()\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')(?!\s*\+)\s*(?=[;)\r\n}]|$)/g
  for (const match of script.matchAll(literals)) {
    const literal: string = match[1] ?? match[2]
    const value = literal.replace(/\\(?:u([0-9a-f]{4})|x([0-9a-f]{2})|(["'\\/]))/gi,
      (_, u, x, char) => char ?? String.fromCharCode(parseInt(u ?? x, 16)))
    if (/<a\b/i.test(value)) parts.push(value)
  }
  return parts
}

function isRelay(outer: URL, allowedHosts: readonly string[]): boolean {
  const pending = [outer]
  const absoluteTarget = /^(?:https?:)?[/\\]{2}/i
  while (pending.length) {
    const url = pending.pop()!
    if (/\/(?:share|redirect|proxy)(?:[./_-]|$)/i.test(decoded(url.pathname))) return true
    for (const [key, raw] of url.searchParams) {
      const value = raw.trim()
      const targetValue = absoluteTarget.test(value) ? value : decoded(value).trim()
      if (!absoluteTarget.test(targetValue) && key.toLowerCase() !== 'fileurl') continue
      const target = URL.parse(targetValue, url.origin + url.pathname)
      if (!isDownloadPath(url) || !target || !isAllowedUrl(target.href, allowedHosts)) return true
      pending.push(target)
    }
  }
  return false
}

export function validateAttachment(link: AttachmentLink, allowedHosts: readonly string[]): string | null {
  if (!isAllowedUrl(link.url, allowedHosts)) return '附件协议、主机或参数未通过白名单'
  const url = new URL(link.url)
  const path = decoded(url.pathname)
  if (isRelay(url, allowedHosts)) return '分享或中转地址'
  if (/\/(?:index|list|more|search)(?:_\d+)?(?:\.[a-z]+)?\/?$/i.test(path)
    || /\.(?:[sj]?html?|jhtml)$/i.test(path) || (path.endsWith('/') && !url.search)) return '栏目或正文页'
  if (hasAttachmentSuffix(path + url.search) || isDownloadPath(url)) return null
  if (/\/(?:article|art|content|detail|news)(?:\/[^/]*)?\/?$/i.test(path)) return '栏目或正文页'
  if (attachmentLabel(link.name)) return null
  return '缺少附件标识'
}

function attachmentLabel(name: string) {
  return hasAttachmentSuffix(name) || /附件|下载|download|downfile|attach|\bfile\b/i.test(name)
}

function nameRank(name: string, queryName: string) {
  if (!name || /^(?:附件\s*\d*|下载|附件下载|点击下载|(?:download|downfile)(?:\.jsp)?)$/i.test(name)) return 0
  if (name === queryName) return 1
  return /^[\w.-]+\.[a-z\d]{1,5}$/i.test(name) ? 2 : 3
}

export function extractAttachments(html: string, baseUrl: string, allowedAttachmentHosts: readonly string[]) {
  const $ = load(html)
  $('nav,header,footer,[role="navigation"]').remove()
  const scripts = $('script').toArray().flatMap(s => staticAnchors($(s).html() ?? ''))
  $('script').remove()
  $('body').append(scripts.join('\n'))
  const found = new Map<string, AttachmentLink>()
  const rejected: Array<{ url: string; reason: string }> = []
  $('a[href]').each((_, el) => {
    const a = $(el)
    const href = a.attr('href')!.trim()
    const label = a.text().replace(/\s+/g, ' ').trim()
    const download = a.attr('download')
    const names = [label, download, a.attr('title')].filter((n): n is string => !!n)
    if (download === undefined && !names.length && a.find('img').length && /\.(?:jpe?g|png|gif|webp)(?:[?#]|$)/i.test(href)) return
    const absolute = resolveAbsoluteUrl(baseUrl, href)
    const semantic = names.some(attachmentLabel)
    if (!hasAttachmentSuffix(href) && download === undefined && !semantic
      && !(absolute && isDownloadPath(new URL(absolute)))) return
    if (!absolute) { rejected.push({ url: auditUrl(href), reason: '无有效地址' }); return }
    const target = new URL(absolute)
    target.hash = ''
    const queryName = decoded(target.searchParams.get('fileName') ?? target.searchParams.get('filename') ?? '').trim()
    if (queryName) names.push(queryName)
    const rank = (name: string) => nameRank(name, queryName)
    const name = names.sort((a,b) => rank(b) - rank(a))[0] ?? ''
    const link = { name: name || decoded(target.pathname.split('/').pop() ?? '') || '附件下载', url: target.href }
    if ((download !== undefined || semantic) && !attachmentLabel(link.name)
      && !hasAttachmentSuffix(link.url) && !isDownloadPath(target)) link.name = '附件：' + link.name
    const reason = validateAttachment(link, allowedAttachmentHosts)
    if (reason) { rejected.push({ url: auditUrl(absolute), reason }); return }
    const key = canonicalizeUrl(link.url)
    const old = found.get(key)
    if (!old) found.set(key, link)
    else if (rank(link.name) > rank(old.name)) old.name = link.name
  })
  return { attachments: [...found.values()], rejected }
}
