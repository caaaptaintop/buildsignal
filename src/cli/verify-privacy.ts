import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { load } from 'cheerio'
import type { Pool } from 'pg'
import { createPool } from '../db/pool.js'
import { isBodyBlocks } from '../shared/body-blocks.js'
import { fontStylesheet } from '../site/styles.js'
import { brandAssets, ogCard } from '../site/brand.js'
import { sponsorAssets } from '../site/sponsor.js'

const manifestName = 'build-manifest.json'
const articleRoute = /^articles\/([1-9]\d*)\/(?:index\.html)?$/
const textPath = /^(?:[a-z\d_-]+\/)*[a-z\d_-]+\.(?:html|css|js|xml|json|txt)$/i
const binarySignature = /^(?:\s*%PDF-|PK[\x03\x05\x07][\x04\x06\x08]|\xd0\xcf\x11\xe0|\x89PNG\r\n|\xff\xd8\xff|GIF8[79]a|RIFF.{4}WEBP|Rar!\x1a|7z\xbc\xaf|\x1f\x8b|.{4}ftyp)/s
const embeddedAttachment = /\bdata:\s*(?:image|audio|video|font)\/[^,\s]+,|\bdata:\s*application\/(?:pdf|zip|octet-stream|msword|vnd\.)[^,\s]*,/i
const decoder = new TextDecoder('utf-8', { fatal: true })

const credentialUrl = /\b(?:postgres(?:ql)?|mysql|redis|https?):\/\/[^\s/@:]+:[^\s/@]+@/i
// 中文公文括号内的裸政务域名与菜单路径，到右括号即结束。只识别完整的原文标点和菜单，不改变其他检测输入。
const menu = /（https?:\/\/[a-z0-9.-]+\.gov\.cn，路径：首页(?:→“[\p{Script=Han}]{1,20}”)+）(?=\p{Script=Han}[^<>@。]{0,100}。[^<>@]{0,150}邮件至：)/giu
const contextualPrivate = [
  /(?:\b(?:site[\s_-]*owner|site[\s_-]*author|owner[\s_-]*marker)|站主)\s*["']?\s*[:=：]\s*["']?[^\s<"']+/i,
  /<meta\b[^>]*\bname\s*=\s*["'](?:author|owner|webmaster)["'][^>]*>/i,
  /(?:\/Users\/|\/home\/)[a-z\d_.-]+\//i,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:sk-(?:proj-|ant-)?[\w-]{16,}|AIza[\w-]{30,}|gh[pousr]_[a-z\d]{20,})\b/i,
  /\b(?:authorization["']?\s*[:=]\s*["']?\s*(?:bearer|basic)\s+|(?:[\w-]*(?:api[\s_-]*(?:key|token)|access[\s_-]*token|client[\s_-]*secret|password|passwd)|x-auth-key)["']?\s*[:=：]\s*["']?\s*)[a-z\d_./+=-]{8,}/i,
  credentialUrl,
  /\b(?:(?:cloudflare|cf)[\s_-]*)?(?:account|zone)[\s_-]*id["']?\s*[:=：]\s*["']?\s*[a-f\d]{32}\b/i,
  /\b(?:(?:cloudflare|cf)[\s_-]*(?:pages[\s_-]*)?(?:project|deployment)|deployment)[\s_-]*id["']?\s*[:=：]\s*["']?\s*(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\b/i,
  /\b(?:api\.cloudflare\.com\/client\/v4\/(?:accounts|zones)|dash\.cloudflare\.com)\/[a-f\d]{32}\b/i,
  /\b(?:api|dash)\.cloudflare\.com\/[^\s"'<>]*\/deployments\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\b/i,
]

function normalized(text: string) {
  return text.replace(/&(?:amp;)*(?:#(?:x([a-f\d]+)|(\d+));|(amp|apos|quot|commat|period|colon);)/gi,
    (entity, hex, decimal, name) => {
      if (name) return ({ amp: '&', apos: "'", quot: '"', commat: '@', period: '.', colon: ':' } as Record<string, string>)[name.toLowerCase()]
      const code = hex ? parseInt(hex, 16) : Number(decimal)
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity
    }).replace(/\\(?:u([a-f\d]{4})|x([a-f\d]{2}))/gi, (_, unicode, hex) => String.fromCharCode(parseInt(unicode ?? hex, 16)))
    .replace(/(?:%[a-f\d]{2})+/gi, value => {
      try { return decodeURIComponent(value) } catch { return value }
    }).normalize('NFKC')
}

function emailsFromNormalized(normText: string) {
  return normText.replaceAll(fontStylesheet, ' ').toLowerCase().match(
    /[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+@[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)*\.(?=[\p{L}\p{N}-]*\p{L})[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?/giu,
  ) ?? []
}

function emails(text: string) {
  // 字体 CDN 的固定包版本含有 @，其完整 URL 无邮箱地址。
  return emailsFromNormalized(normalized(text))
}

function privateValues(env: NodeJS.ProcessEnv) {
  const split = (value: string | undefined) => value?.split(/[,\r\n]+/) ?? []
  const ids = split(env.PRIVACY_CF_PRIVATE_IDS)
  const owners = split(env.PRIVACY_OWNER_MARKERS)
  const secrets = split(env.PRIVACY_PRIVATE_VALUES)
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue
    if (/^(?:CF|CLOUDFLARE)_(?:PAGES_)?(?:ACCOUNT|ZONE|PROJECT|DEPLOYMENT)_ID$/.test(key)) ids.push(value)
    if (/^(?:CLOUDFLARE|CF|DEEPSEEK|GEMINI|GOOGLE|OPENAI|ANTHROPIC)_(?:API_KEY|API_TOKEN)$/.test(key)) secrets.push(value)
  }
  const unique = (values: string[]) => [...new Set(values.map(value => normalized(value.trim()).toLowerCase()).filter(Boolean))]
  return { ids: unique(ids), owners: unique(owners), secrets: unique(secrets) }
}

function parseJson(text: string | undefined): unknown {
  try { return text === undefined ? undefined : JSON.parse(text) } catch { return undefined }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sameSet(expected: Set<string>, actual: Set<string>) {
  return expected.size === actual.size && [...expected].every(path => actual.has(path))
}

function stringSet(value: unknown): Set<string> | null {
  if (!Array.isArray(value) || !value.every(path => typeof path === 'string')) return null
  const set = new Set<string>(value)
  return set.size === value.length ? set : null
}

function articleLink(value: string, base: URL, page: string) {
  const link = URL.parse(value, new URL(page, base))
  if (!link || link.origin !== base.origin || !link.pathname.startsWith(base.pathname)) return undefined
  const id = articleRoute.exec(link.pathname.slice(base.pathname.length))?.[1]
  return id ? Number(id) : undefined
}

function scanEmails(path: string, text: string, normText: string, base: URL, check: (text: string, id?: number) => void) {
  if (!emailsFromNormalized(normText).length) return
  const detail = articleRoute.exec(path)?.[1]
  if (detail) { check(text, Number(detail)); return }
  if (path === 'assets/search-data.js') {
    const body = /^window\.__bsSearchLoad\((\{[^\n]*\})\)\s*$/.exec(text)?.[1]
    const payload = parseJson(body)
    if (body && record(payload) && payload.v === 1
      && ['s', 'p', 't', 'dt', 'ds', 'o', 'n', 'l', 'r'].every(key => Array.isArray(payload[key]))) {
      const p = payload.p as unknown[], o = payload.o as unknown[], r = payload.r as unknown[]
      const unmatched = new Map<string, number>()
      for (const email of emails(body)) unmatched.set(email, (unmatched.get(email) ?? 0) + 1)
      const countUsed = (encoded: string, id?: number) => {
        check(encoded, id)
        for (const email of emails(encoded)) unmatched.set(email, (unmatched.get(email) ?? 0) - 1)
      }
      for (const key of ['s', 't', 'dt', 'ds', 'n', 'l']) countUsed(JSON.stringify(payload[key]))
      const usedP = new Set<number>(), usedO = new Set<number>()
      for (const tuple of r) {
        if (!Array.isArray(tuple) || typeof tuple[0] !== 'number') { countUsed(JSON.stringify(tuple)); continue }
        const [id, title, pi, , , , , , , , , oi, rel, aiSummary = '', , , , an = []] = tuple
        if (typeof pi === 'number' && pi >= 0 && pi < p.length) {
          const encodedPub = JSON.stringify(p[pi])
          if (!usedP.has(pi)) { usedP.add(pi); countUsed(encodedPub, id) }
          else check(encodedPub, id)
        }
        if (typeof oi === 'number' && oi >= 0 && oi < o.length) {
          const encodedOrigin = JSON.stringify(o[oi])
          if (!usedO.has(oi)) { usedO.add(oi); countUsed(encodedOrigin, id) }
          else check(encodedOrigin, id)
        }
        countUsed(JSON.stringify([title, rel, aiSummary, an]), id)
      }
      for (const [email, count] of unmatched) for (let i = 0; i < count; i++) check(email)
      return
    }
    check(text)
    return
  }
  const index = path === 'search-index.json' ? text
    : path === 'assets/search.js' ? /\nstartSearch\((\[[^\n]*\])(?:,\s*\d+)?\)\s*$/.exec(text)?.[1] : undefined
  const rows = parseJson(index)
  if (index && Array.isArray(rows)) {
    const unmatched = new Map<string, number>()
    for (const email of emails(index)) unmatched.set(email, (unmatched.get(email) ?? 0) + 1)
    for (const row of rows) {
      const encoded = JSON.stringify(row)
      check(encoded, record(row) && typeof row.id === 'number' ? row.id : undefined)
      for (const email of emails(encoded)) unmatched.set(email, (unmatched.get(email) ?? 0) - 1)
    }
    for (const [email, count] of unmatched) for (let i = 0; i < count; i++) check(email)
    if (path === 'assets/search.js') check(text.slice(0, text.lastIndexOf('\nstartSearch(')))
    return
  }
  const feedPaths = new Set(['feed.xml', 'featured/feed.xml', 'daily/feed.xml'])
  if (!path.endsWith('.html') && !feedPaths.has(path)) { check(text); return }
  const rss = feedPaths.has(path)
  const $ = load(text, { xml: { xmlMode: rss, withStartIndices: true, withEndIndices: true } })
  let offset = 0
  $(rss ? 'channel > item' : 'a[href]').each((_, element) => {
    const id = articleLink(rss ? $(element).children('link').text().trim() : $(element).attr('href')!, base, path)
    const { startIndex, endIndex } = element
    if (id === undefined || startIndex === null || endIndex === null || startIndex < offset) return
    check(text.slice(offset, startIndex))
    check(text.slice(startIndex, endIndex + 1), id)
    offset = endIndex + 1
  })
  check(text.slice(offset))
}

export async function verifyPrivacy(directory: string, pool: Pool, env = process.env) {
  if (!(await lstat(directory)).isDirectory()) throw new Error('invalid_directory')
  const { ids, owners, secrets } = privateValues(env)
  const report = { files: 0, filesScanned: 0, publicArticles: 0, emailsChecked: 0, unverifiedEmails: 0,
    privateFiles: 0, attachmentFiles: 0, manifestErrors: 0, articleSetErrors: 0, errors: 0,
    knownPrivateIds: ids.length, knownOwnerMarkers: owners.length, knownCredentialValues: secrets.length,
    contextualChecks: contextualPrivate.length }
  const { rows } = await pool.query<{ id: number; sourceText: string; bodyBlocks?: unknown }>(`
    SELECT a.id, to_jsonb(a)->'body_blocks' AS "bodyBlocks",
      jsonb_build_array(a.title,a.publisher,a.original_url,a.excerpt_paragraphs,a.body_paragraphs,
      (SELECT jsonb_agg(jsonb_build_array(link->>'name',link->>'url'))
        FROM jsonb_array_elements(COALESCE(a.raw->'attachments','[]'::jsonb)) link))::text AS "sourceText"
    FROM v_public_articles a JOIN source_columns c USING(source_id,column_id) WHERE c.enabled`)
  const allowedEmails = new Map(rows.map(row => [row.id, new Set([
    ...emails(row.sourceText), ...(isBodyBlocks(row.bodyBlocks) ? emails(JSON.stringify(row.bodyBlocks)) : []),
  ])]))
  report.publicArticles = allowedEmails.size
  const checkEmails = (text: string, id?: number) => {
    const allowed = id === undefined ? undefined : allowedEmails.get(id)
    for (const email of emails(text)) {
      report.emailsChecked++
      if (!allowed?.has(email)) report.unverifiedEmails++
    }
  }

  const known = [...ids, ...secrets]
  const files = new Map<string, { bytes: number; sha256: string } | null>()
  const manifestPath = join(directory, manifestName)
  const manifestStat = await lstat(manifestPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  const manifestData = manifestStat?.isFile() ? await readFile(manifestPath) : undefined
  const manifest = parseJson(manifestData?.toString('utf8'))
  const base = record(manifest) && typeof manifest.siteBaseUrl === 'string' ? URL.parse(manifest.siteBaseUrl) : null
  const validBase = base && /^https?:$/.test(base.protocol) && !base.username && !base.password && !base.search && !base.hash
  if (!validBase) report.manifestErrors++
  const site = validBase ? base : new URL('https://invalid.example/')
  if (!site.pathname.endsWith('/')) site.pathname += '/'

  async function walk(prefix = '') {
    for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name
      if (entry.isDirectory()) { await walk(path + '/'); continue }
      files.set(path, null)
      let text = ''
      let normText = ''
      const brandAsset = brandAssets.get(path)
      const approvedPng = path === ogCard.path ? ogCard : sponsorAssets.get(path)
      if (!entry.isFile() || (path !== '_headers' && !textPath.test(path) && brandAsset === undefined && approvedPng === undefined)) {
        report.attachmentFiles++
      } else {
        const data = (path === manifestName ? manifestData : undefined) ?? await readFile(join(directory, path))
        const file = { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }
        files.set(path, file)
        report.filesScanned++
        if (approvedPng) {
          if (file.bytes !== approvedPng.bytes || file.sha256 !== approvedPng.sha256) report.attachmentFiles++
        } else if (binarySignature.test(data.toString('latin1', 0, 1024))) report.attachmentFiles++
        else {
          try { text = decoder.decode(data) } catch { report.attachmentFiles++ }
          normText = normalized(text)
          if ((brandAsset !== undefined && !data.equals(Buffer.from(brandAsset)))
            || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) || embeddedAttachment.test(normText)) report.attachmentFiles++
          scanEmails(path, text, normText, site, checkEmails)
        }
      }
      const normPath = normalized(path)
      const content = normPath + '\n' + normText
      const lower = content.toLowerCase()
      const ownerEmail = owners.length && emailsFromNormalized(content).some(email => owners.some(marker => email.includes(marker)))
      if (ownerEmail || known.some(value => lower.includes(value)) || contextualPrivate.some(pattern =>
        pattern.test(content) && (pattern !== credentialUrl || !articleRoute.test(path) ||
          credentialUrl.test(normalized(text.replace(menu, '$& ')))))) report.privateFiles++
      for (const email of emailsFromNormalized(normPath)) {
        report.emailsChecked++
        report.unverifiedEmails++
      }
    }
  }
  await walk()
  report.files = files.size
  const brandAssetCount = [...brandAssets.keys()].filter(path => files.has(path)).length
  if (brandAssetCount !== 0 && brandAssetCount !== brandAssets.size) report.manifestErrors++
  const sponsorAssetCount = [...sponsorAssets.keys()].filter(path => files.has(path)).length
  if (sponsorAssetCount !== 0 && sponsorAssetCount !== sponsorAssets.size) report.manifestErrors++

  const detailPaths = new Set([...files.keys()].filter(path => articleRoute.test(path)))
  const publicPaths = new Set([...allowedEmails.keys()].map(id => `articles/${id}/index.html`))
  if (!sameSet(detailPaths, publicPaths)) report.articleSetErrors++

  if (!record(manifest) || typeof manifest.modelCallsEnabled !== 'boolean'
    || !Array.isArray(manifest.files) || !record(manifest.counts)) report.manifestErrors++
  else {
    const routes = stringSet(manifest.routes)
    const actualRoutes = new Set([...files.keys()].filter(path => !path.startsWith('assets/')))
    const excludes = stringSet(manifest.checksumExcludes)
    if (!routes || !sameSet(routes, actualRoutes) || !excludes || !sameSet(excludes, new Set([manifestName]))
      || manifest.counts.files !== files.size || manifest.counts.routes !== actualRoutes.size
      || manifest.counts.articles !== detailPaths.size) report.manifestErrors++
    const listed = new Set([manifestName])
    for (const entry of manifest.files) {
      if (!record(entry) || typeof entry.path !== 'string' || listed.has(entry.path)) { report.manifestErrors++; continue }
      listed.add(entry.path)
      const file = files.get(entry.path)
      if (!file || entry.bytes !== file.bytes || entry.sha256 !== file.sha256) report.manifestErrors++
    }
    if (!sameSet(listed, new Set(files.keys()))) report.manifestErrors++
  }
  report.errors = report.unverifiedEmails + report.privateFiles + report.attachmentFiles + report.manifestErrors + report.articleSetErrors
  return report
}

async function main() {
  const { values } = parseArgs({ options: { 'out-dir': { type: 'string', default: 'dist-site' } } })
  const directory = values['out-dir']
  if (!directory.trim()) throw new Error('invalid_directory')
  const pool = createPool()
  const report = await verifyPrivacy(directory, pool).finally(() => pool.end())
  console.log(JSON.stringify(report))
  if (report.errors) process.exitCode = 1
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => {
    console.log(JSON.stringify({ errors: 1 }))
    process.exitCode = 1
  })
}
