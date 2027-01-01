import {publicInput,rosterText} from '../shared/reading-policy.js'
import {scannedAttachmentOnly,TransientAttachmentError,isScannedAttachmentNote,isTransientAttachmentNote,unavailable} from '../shared/attachment-policy.js'
import type { Pool } from 'pg'
import { readAttachments, type AttachmentResult } from './attachments.js'
import { AiClient, hasPrivateContact, hasPrivateEmail, maskContacts } from './client.js'
import { missingLink, retainClassification, articleInputs, incrementalScope, newPaidInput, notUnderRepair, decisionPromptVersion, type DecisionArticle } from './decision.js'
import { AiError, dateEvidence, domainTags, object, text, type ArticleTier, type DocStage, type DocType, type DomainTag } from './types.js'

export const enrichmentPromptVersion = 'm4-2'
export const acceptedEnrichmentVersions = ['m4-1', 'm4-2'] as const

const normalizeCopy = (value: string) => value.normalize('NFKC').replace(/^【[^】]{1,8}】/u, '').replace(/[^\p{L}\p{N}]/gu, '')

export function repeatsNotice(title: string, summary: string, points: readonly string[]) {
  const subject = normalizeCopy(title.replace(/^.*?关于/, ''))
  return [summary, ...points].flatMap(s => s.split(/[。；！？]/u)).every(s => {
    const line = normalizeCopy(s)
    if (line.length < 8 || subject.includes(line)) return true
    const clipped = line.replace(/^.*?(?:印发|发布|转发|公布)/u, '').replace(/的?(?:通知|公告|公示)$/u, '')
    return (clipped.length >= 8 && subject.includes(clipped))
      || /^(?:由.{3,55}(?:联合)?(?:发布|印发|制定)|(?:请|要求)(?:各地|各有关单位|有关单位).{0,10}(?:贯彻|落实|执行))$/u.test(line)
  })
}

export interface EnrichableArticle extends DecisionArticle {
  docType: DocType
  docStage: DocStage
  domainTags: DomainTag[]
  importanceScore: number
  tier: ArticleTier
  tierReason: string
  enrichmentHash: string
}

export function legalTags(value: unknown): DomainTag[] {
  return Array.isArray(value) ? domainTags.filter(tag => value.includes(tag)) : []
}

const officialReferenceRules: readonly [kind: 'std_no' | 'date' | 'clause', pattern: RegExp][] = [
  ['std_no', /[A-Z]{1,5}[ /T.-]*\d{3,}(?:-\d{2,4})?/g],
  ['date', /(?:\d{2,4}|[〇零一二三四五六七八九十]{2,4})年(?:[\d一二三四五六七八九十]+月(?:[\d一二三四五六七八九十]+[日号])?)?/g],
  ['date', /(?<![A-Z0-9/.-])\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?(?![\d/.-])|[\d一二三四五六七八九十]+月(?:[\d一二三四五六七八九十]+[日号])?/g],
  ['clause', /第[\d一二三四五六七八九十百千万零〇之]+[条款项章号]/g],
]
const docNumberPattern = /((?:[\u4e00-\u9fff]{1,20}|[A-Z][A-Z/.-]{0,15})?)〔(\d{4})〕(\d+)号/g
const documentLeadIn = /^.*(?:根据|依据|按照|依照|参照|文件编号为?|编号为?|文号为?|印发|发布|转发|公布|通知|公告|通告|详见|按|据|依|见|为|的)(?=[\u4e00-\u9fff]{1,12}$)/u

interface DocRef {
  key: string
  display: string
}

function parseDocNumbers(normalized: string): DocRef[] {
  const out: DocRef[] = []
  for (const m of normalized.matchAll(docNumberPattern)) {
    const rawAgency = m[1] ?? ''
    const agency = rawAgency.replace(documentLeadIn, '')
    const year = m[2], seq = String(Number(m[3]))
    out.push({ key: `${agency}|${year}|${seq}`, display: `${agency}〔${year}〕${m[3]}号` })
  }
  return out
}

const chineseDigits: Record<string, string> = {
  '〇': '0', '零': '0', '○': '0', 'O': '0', '0': '0',
  '一': '1', '二': '2', '三': '3', '四': '4', '五': '5',
  '六': '6', '七': '7', '八': '8', '九': '9',
}

function isValidMonthDay(month: number, day: number, year = 2024) {
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function canonicalDate(match: string, year: string, month: string, day: string) {
  return isValidMonthDay(+month, +day, +year) ? `${year}年${Number(month)}月${Number(day)}日` : match
}

function parseChineseYear(s: string): string | null {
  if (s.length !== 4) return null
  let out = ''
  for (const ch of s) {
    const d = chineseDigits[ch]
    if (!d) return null
    out += d
  }
  const n = Number(out)
  return n >= 1900 && n <= 2100 ? out : null
}

function parseChineseSmallInt(s: string, max: number): number | null {
  if (/^\d{1,2}$/.test(s)) {
    const n = Number(s)
    return n >= 1 && n <= max ? n : null
  }
  const clean = s.replace(/^[〇零]/, '')
  if (!clean) return null
  let n = 0
  if (clean === '十') n = 10
  else if (clean.startsWith('十') && clean.length === 2) {
    const ones = chineseDigits[clean[1]]
    if (!ones || ones === '0') return null
    n = 10 + Number(ones)
  } else if (clean.endsWith('十') && clean.length === 2) {
    const tens = chineseDigits[clean[0]]
    if (!tens || tens === '0') return null
    n = Number(tens) * 10
  } else if (clean.length === 3 && clean[1] === '十') {
    const tens = chineseDigits[clean[0]], ones = chineseDigits[clean[2]]
    if (!tens || !ones || tens === '0' || ones === '0') return null
    n = Number(tens) * 10 + Number(ones)
  } else if (clean.length === 1) {
    const ones = chineseDigits[clean]
    if (!ones || ones === '0') return null
    n = Number(ones)
  } else return null
  return n >= 1 && n <= max ? n : null
}

function normalizeGrounded(s: string) {
  return s.normalize('NFKC')
    .replace(/\r?\n+/g, '\n')
    .replace(/[ \t\f\v\u00a0\u3000]+/g, '')
    .replace(/[—–―−‐‑﹣－]+/g, '-')
    .replace(/[【\[〔]/g, '〔')
    .replace(/[】\]〕]/g, '〕')
    .replace(/(?:\(|（|〔)(\d{4})(?:\)|）|〕)(\d+)号/g, '〔$1〕$2号')
    .replace(/(?<![\d〇零○一二三四五六七八九])([〇零○0O一二三四五六七八九]{4})(?=(?:[-~〜]|起至|起到|起[-~〜]|至|到)[〇零○0O一二三四五六七八九]{4}年)/g,
      (match, y) => parseChineseYear(y) ?? match)
    .replace(/(?<![\d〇零○一二三四五六七八九])([〇零○0O一二三四五六七八九]{4})年(?:([〇零一二三四五六七八九十\d]{1,3})月(?:([〇零一二三四五六七八九十\d]{1,3})[日号])?)?/g,
      (match, rawY: string, rawM?: string, rawD?: string) => {
        const y = parseChineseYear(rawY)
        if (!y) return match
        if (rawM !== undefined && rawD !== undefined) {
          const m = parseChineseSmallInt(rawM, 12), d = parseChineseSmallInt(rawD, 31)
          return m !== null && d !== null && isValidMonthDay(m, d, +y) ? `${y}年${m}月${d}日` : match
        }
        if (rawM !== undefined) {
          const m = parseChineseSmallInt(rawM, 12)
          return m !== null ? `${y}年${m}月` : match
        }
        return `${y}年`
      })
    .replace(/(?<![\d〇零一二三四五六七八九十])([〇零一二三四五六七八九十]{1,3})月(?:([〇零一二三四五六七八九十\d]{1,3})[日号])?/g,
      (match, rawM: string, rawD?: string) => {
        const m = parseChineseSmallInt(rawM, 12)
        if (m === null) return match
        if (rawD !== undefined) {
          const d = parseChineseSmallInt(rawD, 31)
          return d !== null && isValidMonthDay(m, d) ? `${m}月${d}日` : match
        }
        return `${m}月`
      })
    .replace(/(?<=\d{1,2}月\d{1,2}日?(?:[-~〜]|起至|起到|起[-~〜]|至|到))([〇零一二三四五六七八九十]{1,3})[日号]/g,
      (match, rawD: string) => {
        const d = parseChineseSmallInt(rawD, 31)
        return d !== null ? `${d}日` : match
      })
    .replace(/(?<!\d)(\d{4})年(\d{1,2})月(\d{1,2})[日号]/g, canonicalDate)
    .replace(/(?<!\d)(\d{4})年(\d{1,2})月(?!\d)/g,
      (match, y: string, m: string) => +m >= 1 && +m <= 12 ? `${y}年${Number(m)}月` : match)
    .replace(/(?<![\d年])(\d{1,2})月(\d{1,2})[日号]/g,
      (match, m: string, d: string) => isValidMonthDay(+m, +d) ? `${Number(m)}月${Number(d)}日` : match)
    .replace(/(?<![\d年])(\d{1,2})月(?!\d)/g,
      (match, m: string) => +m >= 1 && +m <= 12 ? `${Number(m)}月` : match)
    .replace(/(?<![A-Z0-9/.-])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?![\d/.-])/g, canonicalDate)
    .replace(/(?<![A-Z0-9/.-])(\d{4})[-/](\d{1,2})(?![\d/.-])/g,
      (match, y: string, m: string) => +y >= 1900 && +y <= 2100 && +m >= 1 && +m <= 12 ? `${y}年${Number(m)}月` : match)
}

function extractAnchorYears(source: string): Set<string> {
  const years = new Set<string>()
  const nfkc = source.normalize('NFKC')
  for (const m of nfkc.matchAll(/(?<!\d)(\d{4})-0?(\d{1,2})-0?(\d{1,2})\s+\1年0?\2月0?\3日/g)) {
    years.add(m[1])
  }
  for (const rawLine of nfkc.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.length > 60) continue
    const normLine = normalizeGrounded(line)
    const m = normLine.match(/^(?:[\u4e00-\u9fff()、·]{0,35}[:：]?)?(\d{4})年\d{1,2}月(?:\d{1,2}日)?$/)
    if (m && +m[1] >= 1900 && +m[1] <= 2100) years.add(m[1])
  }
  return years
}

function expandDateEvidence(normalizedSource: string, anchorYears: ReadonlySet<string>) {
  const extra: string[] = []
  const omittedYearMonthDays: [number, number][] = []

  for (const m of normalizedSource.matchAll(/(?<!\d)(\d{4})(?:[-~〜]|起至|起到|起[-~〜]|至|到)(\d{4})年/g)) {
    const y1 = +m[1], y2 = +m[2]
    if (y1 >= 1900 && y1 <= 2100 && y2 >= 1900 && y2 <= 2100 && y2 >= y1) extra.push(`${y1}年`, `${y2}年`)
  }
  for (const m of normalizedSource.matchAll(/(?<!\d)(\d{4})年(\d{1,2})月?(?:[-~〜]|起至|起到|起[-~〜]|至|到)(\d{1,2})月/g)) {
    const y = +m[1], m1 = +m[2], m2 = +m[3]
    if (y >= 1900 && y <= 2100 && m1 >= 1 && m1 <= 12 && m2 >= 1 && m2 <= 12 && m2 >= m1) {
      extra.push(`${y}年${m1}月`, `${y}年${m2}月`, `${m1}月`, `${m2}月`)
    }
  }
  for (const m of normalizedSource.matchAll(/(?<!\d)(\d{4})年(\d{1,2})月(\d{1,2})日?(?:[-~〜]|起至|起到|起[-~〜]|至|到)(\d{1,2})日/g)) {
    const y = +m[1], mo = +m[2], d1 = +m[3], d2 = +m[4]
    if (isValidMonthDay(mo, d1, y)) extra.push(`${y}年${mo}月${d1}日`, `${mo}月${d1}日`)
    if (d2 >= d1 && isValidMonthDay(mo, d2, y)) extra.push(`${y}年${mo}月${d2}日`, `${mo}月${d2}日`)
  }
  for (const m of normalizedSource.matchAll(/(?<!\d)(\d{4})年(\d{1,2})月(\d{1,2})日(?:[-~〜]|起至|起到|起[-~〜]|至|到)(\d{1,2})月(\d{1,2})日/g)) {
    const y = +m[1], m1 = +m[2], d1 = +m[3], m2 = +m[4], d2 = +m[5]
    if (isValidMonthDay(m1, d1, y)) extra.push(`${y}年${m1}月${d1}日`, `${m1}月${d1}日`)
    if ((m2 > m1 || (m2 === m1 && d2 >= d1)) && isValidMonthDay(m2, d2, y)) {
      extra.push(`${y}年${m2}月${d2}日`, `${m2}月${d2}日`)
    }
  }

  let withoutRanges = normalizedSource
    .replace(/(?<!\d)\d{4}年\d{1,2}月\d{1,2}日?(?:(?:[-~〜]|起至|起到|起[-~〜]|至|到)(?:\d{1,2}月)?\d{1,2}日)?/g, ' ')

  // Omitted-year cross-month range: e.g. 12月20日～1月5日 / 12月20日起至1月5日 (cross-year boundary uncertain -> never infer year)
  withoutRanges = withoutRanges.replace(/(?<!\d)(\d{1,2})月(\d{1,2})日(?:[-~〜]|起至|起到|起[-~〜]|至|到)(\d{1,2})月(\d{1,2})日/g,
    (_match, rm1: string, rd1: string, rm2: string, rd2: string) => {
      const m1 = +rm1, d1 = +rd1, m2 = +rm2, d2 = +rd2
      if (isValidMonthDay(m1, d1)) extra.push(`${m1}月${d1}日`)
      if (isValidMonthDay(m2, d2)) extra.push(`${m2}月${d2}日`)
      if (m2 > m1 || (m2 === m1 && d2 >= d1)) {
        if (isValidMonthDay(m1, d1)) omittedYearMonthDays.push([m1, d1])
        if (isValidMonthDay(m2, d2)) omittedYearMonthDays.push([m2, d2])
      }
      return ' '
    })

  // Omitted-year same-month range: e.g. 12月23日至24日 / 12月23日～24日 (right endpoint must satisfy d2 >= d1)
  withoutRanges = withoutRanges.replace(/(?<!\d)(\d{1,2})月(\d{1,2})日?(?:[-~〜]|起至|起到|起[-~〜]|至|到)(\d{1,2})日/g,
    (_match, rmo: string, rd1: string, rd2: string) => {
      const mo = +rmo, d1 = +rd1, d2 = +rd2
      if (isValidMonthDay(mo, d1)) {
        extra.push(`${mo}月${d1}日`)
        if (d2 >= d1) omittedYearMonthDays.push([mo, d1])
      }
      if (d2 >= d1 && isValidMonthDay(mo, d2)) {
        extra.push(`${mo}月${d2}日`)
        omittedYearMonthDays.push([mo, d2])
      }
      return ' '
    })

  for (const m of withoutRanges.matchAll(/(?<!\d)(\d{1,2})月(\d{1,2})日/g)) {
    const mo = +m[1], d = +m[2]
    if (isValidMonthDay(mo, d)) omittedYearMonthDays.push([mo, d])
  }
  for (const m of withoutRanges.matchAll(/(?<!\d)(\d{1,2})(?:[-~〜]|起至|起到|起[-~〜]|至|到)(\d{1,2})月/g)) {
    const m1 = +m[1], m2 = +m[2]
    if (m1 >= 1 && m1 <= 12 && m2 >= 1 && m2 <= 12 && m2 >= m1) extra.push(`${m1}月`, `${m2}月`)
  }
  for (const yStr of anchorYears) {
    const y = +yStr
    for (const [mo, d] of omittedYearMonthDays) {
      if (isValidMonthDay(mo, d, y)) extra.push(`${y}年${mo}月${d}日`)
    }
  }
  return extra.length ? normalizedSource + ' ' + extra.join(' ') : normalizedSource
}

function hasBoundaryMatch(haystack: string, needle: string) {
  let idx = haystack.indexOf(needle)
  const startsDigit = /^\d/.test(needle)
  const endsDigit = /\d$/.test(needle)
  while (idx !== -1) {
    const prevOk = !startsDigit || idx === 0 || !/\d/.test(haystack[idx - 1])
    const nextOk = !endsDigit || idx + needle.length === haystack.length || !/\d/.test(haystack[idx + needle.length])
    if (prevOk && nextOk) return true
    idx = haystack.indexOf(needle, idx + 1)
  }
  return false
}

const amountPattern = /(\d+(?:\.\d+)?)(万|亿)?元/g
const amountRangePattern = /(\d+(?:\.\d+)?)(万|亿)?(元)?(?:[-~〜]|起至|起到|起[-~〜]|至|到)(\d+(?:\.\d+)?)(万|亿)?元/g
const chineseAmountPattern = /([〇零一二两三四五六七八九十百千]{1,8})(万|亿)?元(?!(?:化|结构|体制|论|格局|催化|锂))/g
const chineseAmountRangePattern = /([〇零一二两三四五六七八九十百千]{1,8})(万|亿)?(元)?(?:[-~〜]|起至|起到|起[-~〜]|至|到)([〇零一二两三四五六七八九十百千]{1,8})(万|亿)?元/g
function toFen(num: string, unit?: string) {
  const mult = unit === '亿' ? 1e10 : unit === '万' ? 1e6 : 100
  return Math.round(Number(num) * mult)
}
function parseChineseAmountNumber(s: string): number | null {
  let total = 0, current = 0
  const units: Record<string, number> = { '十': 10, '百': 100, '千': 1000 }
  const digits: Record<string, number> = {
    '〇': 0, '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
  }
  for (const ch of s) {
    if (ch in digits) current = digits[ch]
    else if (ch in units) {
      total += (current || 1) * units[ch]
      current = 0
    } else return null
  }
  total += current
  return total > 0 ? total : null
}
function parseAmounts(normalized: string): { fen: number; raw: string }[] {
  const cleaned = normalized.replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
  const items: { fen: number; raw: string }[] = []
  for (const m of cleaned.matchAll(amountPattern)) items.push({ fen: toFen(m[1], m[2]), raw: m[0] })
  for (const m of cleaned.matchAll(amountRangePattern)) {
    const u1 = m[2] ?? (m[3] ? undefined : m[5]), u2 = m[5]
    items.push({ fen: toFen(m[1], u1), raw: m[1] + (u1 ?? '') + '元' })
    items.push({ fen: toFen(m[4], u2), raw: m[4] + (u2 ?? '') + '元' })
  }
  for (const m of cleaned.matchAll(chineseAmountPattern)) {
    const n = parseChineseAmountNumber(m[1])
    if (n !== null) items.push({ fen: toFen(String(n), m[2]), raw: m[0] })
  }
  for (const m of cleaned.matchAll(chineseAmountRangePattern)) {
    const n1 = parseChineseAmountNumber(m[1]), n2 = parseChineseAmountNumber(m[4])
    const u1 = m[2] ?? (m[3] ? undefined : m[5]), u2 = m[5]
    if (n1 !== null) items.push({ fen: toFen(String(n1), u1), raw: m[1] + (u1 ?? '') + '元' })
    if (n2 !== null) items.push({ fen: toFen(String(n2), u2), raw: m[4] + (u2 ?? '') + '元' })
  }
  return items
}

function sanitizeRefDetail(kind: string, ref: string) {
  const safe = maskContacts(ref.normalize('NFKC')).replace(/[\s\r\n]+/g, '').slice(0, 24)
  return `${kind}:${safe}`
}

export function grounded(value: string, source: string | readonly string[], scannedPdf = false) {
  if (hasPrivateEmail(value)) throw new AiError('private_email')
  if (hasPrivateContact(value)) throw new AiError('private_contact')
  const rawParts = Array.isArray(source) ? source : [source]
  const normParts = rawParts.map(normalizeGrounded)
  const evidence = normParts.join('\n')
  const output = normalizeGrounded(value)
  const expandedDateText = scannedPdf
    ? evidence
    : rawParts.map((raw, idx) => expandDateEvidence(normParts[idx], extractAnchorYears(raw))).join('\n')

  if (!scannedPdf) {
    const knownDocs = new Set(normParts.flatMap(part => parseDocNumbers(part).map(d => d.key)))
    for (const ref of parseDocNumbers(output)) {
      if (!knownDocs.has(ref.key)) throw new AiError('ungrounded', sanitizeRefDetail('doc_no', ref.display))
    }
  }

  const rules = scannedPdf ? officialReferenceRules.slice(-1) : officialReferenceRules
  for (const [kind, pattern] of rules) {
    for (const ref of output.match(pattern) ?? []) {
      if (kind === 'date') {
        if (hasBoundaryMatch(expandedDateText, ref)) continue
        throw new AiError('ungrounded', sanitizeRefDetail(kind, ref))
      }
      if (evidence.includes(ref)) continue
      throw new AiError('ungrounded', sanitizeRefDetail(kind, ref))
    }
  }
  if (!scannedPdf) {
    const knownAmounts = new Set(normParts.flatMap(part => parseAmounts(part).map(item => item.fen)))
    for (const item of parseAmounts(output)) {
      if (!knownAmounts.has(item.fen)) {
        throw new AiError('ungrounded', sanitizeRefDetail('amount', item.raw))
      }
    }
  }
  return value
}

export function validateEnrichment(input: DecisionArticle, raw: unknown, attachmentText = '', scannedPdf = false) {
  const v = object(raw)
  const evidence = [input.title, dateEvidence(input.publishedAt), ...input.bodyParagraphs,
    ...input.attachments.map(x => x.name), attachmentText].join('\n')
  const checked = (s: unknown, n: number) => grounded(text(s, n), evidence, scannedPdf)
  if (!Array.isArray(v.keyPoints) || v.keyPoints.length < 2 || v.keyPoints.length > 5) throw new AiError('invalid_key_points')
  const keyPoints = v.keyPoints.map(point => checked(point, 320))
  if (new Set(keyPoints).size !== keyPoints.length) throw new AiError('invalid_key_points')
  const summary = checked(v.summary, 380)
  if ((input.bodyParagraphs.join('').length >= 450 || attachmentText.trim().length >= 180 || scannedPdf)
    && repeatsNotice(input.title, summary, keyPoints)) throw new AiError('boilerplate_enrichment', 'repeats_notice_title')
  return { summary, keyPoints,
    eventTopicKey: v.eventTopicKey == null || v.eventTopicKey === '' ? null : checked(v.eventTopicKey, 100) }
}

const instructions =
  '只输出严格 JSON 对象 {"summary":"纯字符串","keyPoints":["【核心目标】纯字符串"],"eventTopicKey":"纯字符串或null"}，其中 keyPoints 必须是 2 至 5 条纯字符串数组（严禁输出对象数组）。' +
  'summary 控制在140至240字（不超过260字），keyPoints（实质长文优先输出3至5条）每条控制在100至200字（不超过220字）且互不重复、可回查。' +
  'summary 开门见山直出核心定调、硬量化目标/关键门槛、适用对象与生效或截止节点；跳过印发通知壳子，严禁“为贯彻落实…”“该文件旨在…”等空洞官话套话或仅复述标题、文种、发文机关与「请贯彻执行」。' +
  'keyPoints 强制采用简明结构化维度前缀（如【核心目标】【适用范围】【关键指标】【申报门槛】【执行节点】【政策变化】【监管要求】），每条须落到原文或可读附件中的具体数字、比例、奖补标准、技术参数、责任分工或时间节点，不同要点严禁重复。' +
  '正文较短但附件可读时，重点深挖附件中的技术标准、评价指标、任务清单或实施细则；即使正文或附件开头是发文说明，仍须阅读其后实际条款。' +
  'publishedAt 是原文发布日期。文号、标准号、日期、条款和金额须有直接证据，不得越权推断政策效力、补写义务/禁令/实施时间或编造指标，严禁出现人名、联系方式和邮箱。' +
  '如正文仅含通知且无可读附件，只写原文明确的对象、文号、日期和办理要求。严禁任何过程性免责提示（例如附件未读出、正文仅含通知、以官网原文为准）。' +
  '名单和表格的行号只是定位信息，不得写成政策条款；附件截断时只描述已见条目，禁止据此推算总数；附件未读出时不要提及，也不得推测其内容。eventTopicKey 填明确的事件名，无法识别则填 null。'

function enrichCorrection(error: AiError) {
  if (error.code === 'ungrounded') {
    const ref = error.detail ? `（触发项：${error.detail}）` : ''
    return `上次输出包含原文和可读附件中未出现的文号、标准号、日期、条款或金额${ref}。请严格核对输入材料，删改所有无直接证据的日期、文号、标准号、条款编号和金额，只保留可逐字回查的事实后重新输出合法 JSON。`
  }
  if (error.code === 'boilerplate_enrichment') {
    return '上次输出仅复述了标题、发文机关或「请贯彻执行」等通知壳子。请跳过印发套话，直接提炼正文与可读附件中的硬量化指标、适用范围、申报门槛、关键条款或执行节点后重新输出合法 JSON。'
  }
  return undefined
}

export const enrichmentHashSql = `encode(sha256(convert_to(jsonb_build_array(i."contentHash",d.doc_type,d.doc_stage,d.domain_tags,d.importance_score,
    d.tier_reason)::text,'UTF8')),'hex')`

export const currentL2Inputs = `WITH i AS (${articleInputs}) SELECT i.*, d.doc_type AS "docType", d.doc_stage AS "docStage",
  d.domain_tags AS "domainTags", d.importance_score AS "importanceScore", d.tier, d.tier_reason AS "tierReason",
  ${enrichmentHashSql} AS "enrichmentHash"
  FROM i JOIN article_ai_decisions d ON d.article_id=i.id AND d.content_hash=i."contentHash"
  WHERE d.tier='L2' AND d.prompt_version=$1 AND i.body_status<>'media_only' AND coalesce(i."readingLimit",'')<>'image' AND ${notUnderRepair}
  AND NOT EXISTS(SELECT 1 FROM article_ai_release_guard g WHERE g.article_id=i.id AND g.content_hash IS NULL)`

export async function pendingArticles(pool: Pool, max: number, blocked: string[] = [], recentDay?: string) {
  return (await pool.query<EnrichableArticle>(`WITH i AS (${currentL2Inputs}), pending AS (
    SELECT i.*, row_number() OVER (PARTITION BY i."sourceId" ORDER BY i.published_at DESC,i.id DESC) AS source_rank
    FROM i LEFT JOIN article_ai_enrichments e ON e.article_id=i.id
      WHERE (e.content_hash IS DISTINCT FROM i."enrichmentHash" OR e.prompt_version IS NULL OR NOT (e.prompt_version = ANY($2::text[])))
      AND ${incrementalScope('$5', 'e')}
      AND i."tierReason" IS DISTINCT FROM $4
      AND i.body_status <> 'media_only' AND ${newPaidInput}
      AND (i.id::text || ':' || i."enrichmentHash") <> ALL($3::text[])
    ) SELECT p.* FROM pending p ORDER BY (p.published_at >= $5::date - 2) DESC, (p.source_rank=1 AND NOT EXISTS (
      SELECT 1 FROM article_ai_enrichments e JOIN i ON i.id=e.article_id AND e.content_hash=i."enrichmentHash"
      WHERE e.prompt_version = ANY($2::text[]) AND i."sourceId"=p."sourceId")) DESC,
      (p."sourceId"='official-mohurd') DESC,p."importanceScore" DESC,
      p.published_at DESC,p.id DESC`, [decisionPromptVersion, [...acceptedEnrichmentVersions], blocked, scannedAttachmentOnly, recentDay])).rows.filter(a=>publicInput(a)).slice(0,max)
}

export async function enrichArticle(client: AiClient, a: EnrichableArticle, pool?: Pool, request?: typeof fetch,
  reviewedAttachment?: AttachmentResult, refresh = false) {
  const safe=publicInput(a)
  if (!safe||a.tier !== 'L2') return null
  if(safe!==a)reviewedAttachment=undefined
  a=safe
  const attachment = reviewedAttachment ?? await readAttachments(a, request)
  const substantive = a.bodyParagraphs.join('').trim().length >= 180 && !/本文主要内容以官网附件形式发布/.test(a.bodyParagraphs.join(''))
  if (missingLink(a) || attachment.inlinePdfs.length || rosterText(attachment.attachmentText)) {
    await retainClassification(pool, a)
    return null
  }
  if(unavailable(attachment.attachmentNotes)){
    if (!attachment.attachmentText.trim() && !substantive) {
      if (attachment.hadScanned || isScannedAttachmentNote(attachment.attachmentNotes)) {
        if(pool) await pool.query('UPDATE article_ai_decisions SET tier_reason=$2 WHERE article_id=$1 AND content_hash=$3',[a.id,scannedAttachmentOnly,a.contentHash])
        return null
      }
      if (attachment.hadTransientError || isTransientAttachmentNote(attachment.attachmentNotes)) throw new TransientAttachmentError()
      await retainClassification(pool,a)
      return null
    }
    if (attachment.attachmentText.trim() || substantive) {
      // A failed sibling attachment does not invalidate readable public evidence.
    } else { await retainClassification(pool,a); return null }
  }
  const { value: v, provider, model } = await client.generate('enrich_article', instructions, {
    title: maskContacts(a.title), publishedAt: a.publishedAt, bodyParagraphs: a.bodyParagraphs.map(maskContacts), docType: a.docType, docStage: a.docStage,
    domainTags: a.domainTags, attachmentNames: a.attachments.map(x => maskContacts(x.name)),
    attachmentText: maskContacts(attachment.attachmentText), attachmentNotes: attachment.attachmentNotes,
  }, raw => validateEnrichment(a, raw, attachment.attachmentText), [], enrichCorrection)
  if (pool) {
    const attachmentUsed = provider === 'gemini' ? attachment.attachmentUsed : !!attachment.attachmentText
    const r = await pool.query(`WITH i AS (${currentL2Inputs}) INSERT INTO article_ai_enrichments
      (article_id,content_hash,summary,key_points,tags,importance_score,importance_reason,event_topic_key,provider,model,prompt_version,
       attachment_used,attachment_notes)
      SELECT i.id,i."enrichmentHash",$4,$5::jsonb,i."domainTags",i."importanceScore",i."tierReason",$6,$7,$8,$9,$10,$11
      FROM i WHERE i.id=$2 AND i."enrichmentHash"=$3
      ON CONFLICT (article_id) DO UPDATE SET content_hash=EXCLUDED.content_hash,summary=EXCLUDED.summary,
      key_points=EXCLUDED.key_points,tags=EXCLUDED.tags,importance_score=EXCLUDED.importance_score,
      importance_reason=EXCLUDED.importance_reason,event_topic_key=EXCLUDED.event_topic_key,provider=EXCLUDED.provider,
      model=EXCLUDED.model,prompt_version=EXCLUDED.prompt_version,attachment_used=EXCLUDED.attachment_used,
      attachment_notes=EXCLUDED.attachment_notes,enriched_at=clock_timestamp()
      WHERE article_ai_enrichments.content_hash IS DISTINCT FROM EXCLUDED.content_hash
      OR article_ai_enrichments.prompt_version IS DISTINCT FROM EXCLUDED.prompt_version
      OR $12::boolean
      OR (EXCLUDED.attachment_used AND NOT article_ai_enrichments.attachment_used)`,
    [decisionPromptVersion, a.id, a.enrichmentHash, v.summary, JSON.stringify(v.keyPoints), v.eventTopicKey, provider, model,
      enrichmentPromptVersion, attachmentUsed, attachment.attachmentNotes, refresh])
    if (!r.rowCount) return null
  }
  return { provider, model }
}
