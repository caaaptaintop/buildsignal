import { rosterText, readingScope } from '../shared/reading-policy.js'
import { spawn } from 'node:child_process'
import { lookup } from 'node:dns'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { Readable } from 'node:stream'
import { inflateRawSync } from 'node:zlib'
import iconv from 'iconv-lite'
import type { AttachmentLink } from '../contracts/index.js'
import { validateAttachment } from '../shared/attachments.js'
import { decoded } from '../shared/url.js'
import { maskContacts } from './client.js'

const MB = 1024 * 1024
const maxBytes = 50 * MB, maxText = 12_000, maxXmlBytes = 16 * MB, maxExtractedChars = 30_000
const formName = /报名表|申报表|申请表|登记表|回执|封面|承诺书|空白表|信息采集表|汇总表|意见表|反馈表/
const formats = /\.(txt|csv|docx|xlsx|doc|rtf|wps|pdf|zip|rar|7z)(?=$|[?#&;\s）)])/i

export interface AttachmentResult {
  attachmentUsed: boolean
  attachmentText: string
  inlinePdfs: { name: string; data: string }[]
  attachmentNotes: string | null
  diagnostics?: { name: string; code: string; status?: number; bytes?: number }[]
  hadTransientError?: boolean
  hadScanned?: boolean
  hadRoster?: boolean
}

const blocked = new BlockList()
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(network, bits)
blocked.addSubnet('2001::', 23, 'ipv6')
blocked.addSubnet('2001:db8::', 32, 'ipv6')
blocked.addSubnet('2002::', 16, 'ipv6')
blocked.addSubnet('3fff::', 20, 'ipv6')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

export function isPublicAttachmentAddress(address: string) {
  const type = isIP(address)
  if (type === 4) return !blocked.check(address)
  return type === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
}

// 把校验后的 IP 交给同一次连接的 lookup，避免校验与连接之间重新解析 DNS。
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true, family: options.family }, (error, addresses) => {
    if (error || !addresses.length || addresses.some(a => !isPublicAttachmentAddress(a.address))) {
      callback(error ?? new Error('blocked_address'), '', 0)
      return
    }
    if (options.all) callback(null, addresses)
    else callback(null, addresses[0].address, addresses[0].family)
  })
}

const redirectStatuses = new Set([301, 302, 303, 307, 308])

function allowedAttachmentUrl(file: AttachmentLink, allowedHosts: string[], base?: URL) {
  const url = URL.parse(file.url, base)
  if (!url || url.port || isIP(url.hostname.replace(/^\[|\]$/g, ''))
    || validateAttachment({ ...file, url: url.href }, allowedHosts)) return null
  if (base?.protocol === 'https:' && url.protocol !== 'https:') return null
  url.hash = ''
  return url
}

function requestDirect(url: URL, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const get = url.protocol === 'https:' ? httpsGet : httpGet
    get(url, { lookup: publicLookup, signal, agent: false,
      headers: { 'User-Agent': 'CapxIntelligence/1.0 (official public information reader)' } }, res => {
      if (res.statusCode !== 200) {
        res.destroy()
        if (res.statusCode && redirectStatuses.has(res.statusCode) && res.headers.location?.trim()) {
          resolve(new Response(null, { status: res.statusCode, headers: { location: res.headers.location } }))
        } else {
          const code = res.statusCode && res.statusCode >= 500 ? 'http_5xx' : 'http_4xx'
          reject(Object.assign(new Error(code), { status: res.statusCode }))
        }
        return
      }
      resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
        headers: { 'content-length': res.headers['content-length'] ?? '' },
      }))
    }).once('error', reject).once('close', () => reject(new Error('attachment_connection_closed')))
  })
}

async function download(url: URL, name: string, allowedHosts: string[], request?: typeof fetch) {
  const signal = AbortSignal.timeout(25_000)
  let res: Response
  if (request) res = await request(url, { redirect: 'error', signal })
  else {
    const visited = new Set([url.href])
    res = await requestDirect(url, signal)
    while (redirectStatuses.has(res.status)) {
      if (visited.size > 2) throw new Error('attachment_redirect_limit')
      const rawLocation = res.headers.get('location')!
      const parsed = URL.parse(rawLocation, url)
      if (url.protocol === 'https:' && parsed?.protocol === 'http:') throw new Error('attachment_https_downgrade')
      const next = allowedAttachmentUrl({ name, url: rawLocation }, allowedHosts, url)
      if (!next || visited.has(next.href)) throw new Error('attachment_redirect_rejected')
      visited.add(next.href)
      url = next
      res = await requestDirect(url, signal)
    }
  }
  if (!res.ok || res.redirected || !res.body || Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel()
    if (res.status >= 400 && res.status < 500) throw Object.assign(new Error('http_4xx'), { status: res.status })
    if (res.status >= 500) throw Object.assign(new Error('http_5xx'), { status: res.status })
    if (Number(res.headers.get('content-length')) > maxBytes) throw new Error('too_large')
    throw new Error('invalid_download')
  }
  const reader = res.body.getReader(), chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) throw Object.assign(new Error('attachment_too_large'), { bytes: size })
      chunks.push(value)
    }
    return Buffer.concat(chunks, size)
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
}

async function downloadWithRetry(url: URL, name: string, allowedHosts: string[], request?: typeof fetch) {
  for (let attempt = 0; ; attempt++) {
    try { return await download(url, name, allowedHosts, request) }
    catch (error) {
      const detail = error instanceof Error ? [error.name, (error as NodeJS.ErrnoException).code, error.message].join(' ') : String(error)
      if (!/TimeoutError|AbortError|timeout|ETIMEDOUT|http_5xx|ECONNRESET/.test(detail) || attempt) throw error
      await new Promise(resolve => setTimeout(resolve, 800))
    }
  }
}

function runStdin(command: string, args: string[], input: Buffer, { allowMaxBuffer = false } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, LC_ALL: 'C' },
    })
    const outChunks: Buffer[] = []
    let outBytes = 0, settled = false, truncated = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(new DOMException('timeout', 'TimeoutError'))
    }, 25_000)
    const finish = (err: Error | null, stdout = '') => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(stdout)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return
      outBytes += chunk.length
      if (outBytes > 4 * MB) {
        const keep = Math.max(0, 4 * MB - (outBytes - chunk.length))
        if (keep > 0) outChunks.push(chunk.subarray(0, keep))
        if (allowMaxBuffer) {
          truncated = true
          child.kill('SIGKILL')
          finish(null, Buffer.concat(outChunks).toString('utf8'))
        } else {
          child.kill('SIGKILL')
          finish(Object.assign(new Error('stdout_max_buffer'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }))
        }
        return
      }
      outChunks.push(chunk)
    })
    child.stderr.resume()
    child.on('error', err => finish(err))
    child.on('close', code => {
      if (truncated) return
      const stdout = Buffer.concat(outChunks).toString('utf8')
      if (code === 0) finish(null, stdout)
      else finish(new Error(`${command}_exit_${code}`))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

interface ZipEntry {
  name: string
  flags: number
  method: number
  compSize: number
  uncompSize: number
  localHeaderOffset: number
}

// 纯内存解析 ZIP 中央目录与指定 Office XML，限制解压体积与 XXE，绝不落盘。
function parseZipDirectory(bytes: Buffer): Map<string, ZipEntry> {
  if (bytes.length < 22) throw new Error('invalid_zip')
  const minOffset = Math.max(0, bytes.length - 22 - 65535)
  let eocd = -1
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('invalid_zip')
  const totalEntries = bytes.readUInt16LE(eocd + 10)
  const cdSize = bytes.readUInt32LE(eocd + 12)
  const cdOffset = bytes.readUInt32LE(eocd + 16)
  if (totalEntries > 10_000 || cdOffset + cdSize > eocd) throw new Error('invalid_zip')
  const entries = new Map<string, ZipEntry>()
  let pos = cdOffset
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdOffset + cdSize || bytes.readUInt32LE(pos) !== 0x02014b50) throw new Error('invalid_zip')
    const flags = bytes.readUInt16LE(pos + 8)
    const method = bytes.readUInt16LE(pos + 10)
    const compSize = bytes.readUInt32LE(pos + 20)
    const uncompSize = bytes.readUInt32LE(pos + 24)
    const nameLen = bytes.readUInt16LE(pos + 28)
    const extraLen = bytes.readUInt16LE(pos + 30)
    const commentLen = bytes.readUInt16LE(pos + 32)
    const localHeaderOffset = bytes.readUInt32LE(pos + 42)
    if (pos + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) throw new Error('invalid_zip')
    const name = bytes.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    entries.set(name, { name, flags, method, compSize, uncompSize, localHeaderOffset })
    pos += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function decodeXmlEntities(text: string) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = parseInt(dec, 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

function extractXmlTexts(fragment: string) {
  let out = ''
  for (const m of fragment.matchAll(/<(?:[\w.-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?t>/g)) {
    out += decodeXmlEntities(m[1])
  }
  return out
}

function extractOfficeZip(bytes: Buffer, fmt: 'docx' | 'xlsx') {
  const entries = parseZipDirectory(bytes)
  let remaining = maxXmlBytes
  const readXml = (name: string) => {
    const entry = entries.get(name)
    if (!entry) throw new Error('missing_xml')
    if (entry.flags & 1) throw new Error('encrypted_office')
    if (entry.uncompSize > remaining) throw new Error('bounded_xml')
    const lh = entry.localHeaderOffset
    if (lh + 30 > bytes.length || bytes.readUInt32LE(lh) !== 0x04034b50) throw new Error('invalid_zip')
    const lhNameLen = bytes.readUInt16LE(lh + 26)
    const lhExtraLen = bytes.readUInt16LE(lh + 28)
    const dataStart = lh + 30 + lhNameLen + lhExtraLen
    const dataEnd = dataStart + entry.compSize
    if (dataEnd > bytes.length) throw new Error('invalid_zip')
    const compressed = bytes.subarray(dataStart, dataEnd)
    let raw: Buffer
    if (entry.method === 0) {
      if (compressed.length > remaining) throw new Error('bounded_xml')
      raw = compressed
    } else if (entry.method === 8) {
      raw = inflateRawSync(compressed, { maxOutputLength: remaining })
    } else throw new Error('unsupported_zip_method')
    remaining -= raw.length
    if (remaining < 0 || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(raw.toString('latin1').replace(/\0/g, ''))) {
      throw new Error('bounded_xml')
    }
    return raw.toString('utf8')
  }

  let out = ''
  const emit = (chunk: string) => {
    if (!chunk || out.length >= maxExtractedChars) return
    out += chunk.slice(0, maxExtractedChars - out.length)
  }

  if (fmt === 'docx') {
    const xml = readXml('word/document.xml')
    const tagRe = /<(\/?)(?:[\w.-]+:)?(tbl|tr|tc|p|t)(?:\s[^>]*)?(\/?)>/g
    const rowStack: string[][] = []
    const cellStack: { paras: string[]; current: string; hasT: boolean; raw: string }[] = []
    let bodyPara = '', inBodyP = false, inT = false, lastPos = 0
    for (const m of xml.matchAll(tagRe)) {
      const chunk = xml.slice(lastPos, m.index)
      lastPos = m.index + m[0].length
      const activeCell = cellStack.at(-1)
      if (inT) {
        const decodedChunk = decodeXmlEntities(chunk)
        if (activeCell) activeCell.current += decodedChunk
        else if (inBodyP) bodyPara += decodedChunk
      } else if (activeCell && !activeCell.hasT && chunk) {
        activeCell.raw += decodeXmlEntities(chunk.replace(/<[^>]*>/g, ''))
      }
      const closing = m[1] === '/', name = m[2], selfClosing = m[3] === '/'
      if (selfClosing) continue
      if (name === 'tr') {
        if (!closing) rowStack.push([])
        else {
          const cells = rowStack.pop()
          if (cells?.length) emit(cells.join('\t') + '\n')
        }
      } else if (name === 'tc') {
        if (!closing) cellStack.push({ paras: [], current: '', hasT: false, raw: '' })
        else {
          const cell = cellStack.pop()
          if (cell) {
            if (cell.current.trim()) cell.paras.push(cell.current.trim())
            const text = cell.hasT ? cell.paras.filter(Boolean).join(' ') : cell.raw.replace(/\s+/g, ' ').trim()
            rowStack.at(-1)?.push(text)
          }
        }
      } else if (name === 'p') {
        if (!closing) {
          if (activeCell) activeCell.current = ''
          else if (!rowStack.length) { inBodyP = true; bodyPara = '' }
        } else {
          if (activeCell) {
            if (activeCell.current.trim()) activeCell.paras.push(activeCell.current.trim())
            else if (!activeCell.hasT) activeCell.raw += ' '
            activeCell.current = ''
          } else if (inBodyP) {
            emit(bodyPara + '\n')
            bodyPara = ''
            inBodyP = false
          }
        }
      } else if (name === 't') {
        if (!closing) {
          inT = true
          if (activeCell) activeCell.hasT = true
        } else inT = false
      }
      if (out.length >= maxExtractedChars) break
    }
    return out
  }

  const strings: string[] = []
  if (entries.has('xl/sharedStrings.xml')) {
    const shared = readXml('xl/sharedStrings.xml')
    for (const m of shared.matchAll(/<(?:[\w.-]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?si>/g)) {
      strings.push(extractXmlTexts(m[1]))
    }
  }
  const sheets = [...entries.keys()].filter(name => /^xl\/worksheets\/sheet[0-9]+\.xml$/.test(name)).sort()
  for (const sheetName of sheets) {
    const sheet = readXml(sheetName)
    for (const row of sheet.matchAll(/<(?:[\w.-]+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?row>/g)) {
      for (const cell of row[1].matchAll(/<(?:[\w.-]+:)?c(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?c>)/g)) {
        const attrs = cell[1] ?? '', inner = cell[2] ?? ''
        const type = attrs.match(/\bt="([^"]*)"/)?.[1]
        let value = ''
        if (type === 'inlineStr') value = extractXmlTexts(inner)
        else {
          const v = inner.match(/<(?:[\w.-]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?v>/)?.[1] ?? ''
          if (type === 's') {
            const idx = /^\d+$/.test(v) ? Number(v) : -1
            value = idx >= 0 && idx < strings.length ? strings[idx] : ''
          } else value = decodeXmlEntities(v)
        }
        emit(value)
        emit('\t')
        if (out.length >= maxExtractedChars) break
      }
      emit('\n')
      if (out.length >= maxExtractedChars) break
    }
    if (out.length >= maxExtractedChars) break
  }
  return out
}

async function convert(fmt: string, bytes: Buffer): Promise<{ text?: string }> {
  if (fmt === 'txt' || fmt === 'csv') {
    if (bytes.subarray(0, 4096).includes(0) || /<(?:!doctype html|html|form|script)\b/i.test(bytes.subarray(0, 4096).toString())) throw new Error('invalid_text')
    try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) } }
    catch { return { text: iconv.decode(bytes, 'gbk') } }
  }
  if (fmt === 'docx' || fmt === 'xlsx') return { text: extractOfficeZip(bytes, fmt) }
  if (fmt === 'pdf') {
    const info = await runStdin('pdfinfo', ['-'], bytes).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return ''
      throw error
    })
    if (/^Encrypted:\s+yes\b/m.test(info)) throw new Error('encrypted_pdf')
    const output = await runStdin('pdftotext', ['-enc', 'UTF-8', '-', '-'], bytes, { allowMaxBuffer: true })
    if (output.trim()) return { text: output.replace(/(?<=(?:19|20)\d{2})[ \t]*\r?\n[ \t]*(?=年)/g, '') }
    return {}
  }
  if (fmt === 'rtf') {
    if (bytes.subarray(0, 5).toString() !== '{\\rtf') throw new Error('unsupported_office_format')
    return { text: await runStdin('textutil', ['-noload', '-stdin', '-format', 'rtf', '-convert', 'txt', '-stdout'], bytes) }
  }
  // 旧二进制 .doc/.wps 依赖本地文件路径，遵循零落盘红线统一降级为不可提取。
  throw new Error('unsupported_office_format')
}

export async function readAttachments(article: { title: string; bodyParagraphs: string[]; attachments: AttachmentLink[];
  allowedAttachmentHosts: string[] }, request?: typeof fetch): Promise<AttachmentResult> {
  const { title, bodyParagraphs, attachments, allowedAttachmentHosts } = article
  const result: AttachmentResult = { attachmentUsed: false, attachmentText: '', inlinePdfs: [], attachmentNotes: null, diagnostics: [] }
  if (readingScope(article)) return result
  const files = attachments.map(file => ({ ...file, fmt: (file.name.match(formats) ?? decoded(file.url).match(formats))?.[1].toLowerCase() }))
  const body = bodyParagraphs.join('\n')
  if (!files.length || !(body.trim().length < 500 || /附件|详见|如下|随文印发|全文见/.test(title + body)
    || files.some(({ fmt }) => fmt && ['pdf', 'docx', 'doc', 'wps'].includes(fmt)))) return result

  const notes: string[] = [], primary = files.filter(file => !formName.test(file.name))
  const documents: { name: string; text: string; length: number }[] = []
  const note = (name: string, why: string) => notes.push('附件《' + name + '》' + why + '，请查看官网附件')
  const selected = primary.length ? primary : files
  for (const file of selected.slice(0, 3)) {
    const name = maskContacts(file.name.normalize('NFKC')).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 160)
    const url = allowedAttachmentUrl(file, allowedAttachmentHosts)
    if (!url) {
      note(name, '地址未通过信源白名单校验')
      result.diagnostics!.push({ name, code: 'blocked_address' })
      continue
    }
    if (['zip', 'rar', '7z'].includes(file.fmt ?? '')) { note(name, '为压缩包'); result.diagnostics!.push({ name, code: 'unsupported_format' }); continue }
    if (['doc', 'wps'].includes(file.fmt ?? '')) { note(name, '格式暂不支持在线纯文本提取'); result.diagnostics!.push({ name, code: 'unsupported_format' }); continue }
    if (!file.fmt) { note(name, '格式暂无法解析'); result.diagnostics!.push({ name, code: 'unsupported_format' }); continue }
    try {
      const bytes = await downloadWithRetry(url, file.name, allowedAttachmentHosts, request)
      const { text } = await convert(file.fmt, bytes)
      const content = text?.trim()
      if (content && rosterText(content)) { note(name, '名单不支持解析'); result.hadRoster = true; result.diagnostics!.push({ name, code: 'roster_text' }) }
      else if (content) documents.push({ name, text: content.slice(0, maxText), length: content.length })
      else {
        const scanned = file.fmt === 'pdf'
        note(name, scanned ? '为扫描件，暂无可提取的纯文本' : '暂无可提取的纯文本')
        if (scanned) result.hadScanned = true
        result.diagnostics!.push({ name, code: scanned ? 'scanned_pdf' : 'empty_text' })
      }
    } catch (error) {
      const detail = error instanceof Error ? [error.name, (error as NodeJS.ErrnoException).code, error.message].join(' ') : String(error)
      const raw = error instanceof Error ? error.message : ''
      const code = raw === 'attachment_too_large' || raw === 'too_large' ? 'too_large' :
        /^http_4xx$/.test(raw) ? 'http_4xx' : /^http_5xx$/.test(raw) ? 'http_5xx' :
        /TimeoutError|AbortError|timeout|ETIMEDOUT/.test(detail) ? 'timeout' :
        /ERR_SSL_/.test(detail) ? 'tls_error' : /ECONNRESET|网络/.test(detail) ? 'network_error' :
        /redirect|https_downgrade/.test(raw) ? 'redirect_rejected' : /encrypted/.test(raw) ? 'encrypted_pdf' :
        /unsupported/.test(raw) ? 'unsupported_format' : /blocked_address/.test(raw) ? 'blocked_address' : 'parse_error'
      const transient = code === 'timeout' || code === 'http_5xx'
      if (transient) result.hadTransientError = true
      const status = (error as { status?: number })?.status
      const bytes = (error as { bytes?: number })?.bytes
      result.diagnostics!.push({ name, code, ...(status ? { status } : {}), ...(bytes ? { bytes } : {}) })
      note(name, code === 'timeout' ? '下载失败（超时）' : code === 'too_large' ? '体积超过上限' : '下载或解析失败（' + code + '）')
    }
  }
  const sections = documents.map(({ name, length }, index) => ({
    header: (index ? '\n\n' : '') + '附件《' + name + '》\n', length, index, quota: 0,
  }))
  let remaining = maxText - sections.reduce((total, section) => total + section.header.length, 0)
  // 短附件先取足，剩余额度均分给较长的附件，展示顺序仍按原顺序。
  const shortestFirst = [...sections].sort((a, b) => a.length - b.length)
  shortestFirst.forEach((section, index) => {
    section.quota = Math.min(section.length, Math.floor(remaining / (shortestFirst.length - index)))
    remaining -= section.quota
  })
  result.attachmentText = sections.map(({ header, index, quota }) => {
    const document = documents[index]
    if (quota < document.length) note(document.name, '篇幅较长，本次仅提取节选')
    return header + document.text.slice(0, quota).replace(/[\uD800-\uDBFF]$/u, '')
  }).join('')
  if (selected.length > 3) notes.push('其余附件请查看官网附件')
  result.attachmentUsed = !!(result.attachmentText || result.inlinePdfs.length)
  result.attachmentNotes = notes.length ? notes.join('。') + '。' : null
  if (!result.diagnostics!.length) delete result.diagnostics
  return result
}
