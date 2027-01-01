import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Pool } from 'pg'
import { expect, it, vi, type TestContext } from 'vitest'
import { verifyPrivacy } from '../../src/cli/verify-privacy.js'
import { fontStylesheet } from '../../src/site/styles.js'
import { brandAssets, logoPath, ogCard } from '../../src/site/brand.js'

const contact = (name: string) => `${name}${String.fromCharCode(64)}agency.example.test`
const first = contact('first'), second = contact('second')
const bodyContact = contact('body-only'), unknown = contact('unknown')
const governmentFile = 'https://cdn.agency.example.test/docs/' + randomUUID().replaceAll('-', '') + '.pdf'
const pool = { query: vi.fn(async (_sql: string) => ({ rows: [
  { id: 1, sourceText: JSON.stringify(['第一篇', [first], ['正文公开意见收集邮箱 ' + bodyContact]]) },
  { id: 2, sourceText: JSON.stringify(['第二篇', second]) },
] })) } as unknown as Pool

async function artifact(ctx: TestContext, replace: Record<string, string | Buffer> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'construction-privacy-'))
  ctx.onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const base = 'https://site.example.test/pub/'
  const index = JSON.stringify([{ id: 1, excerpt: first }, { id: 2, excerpt: second }])
  const files = {
    'index.html': `<a href="articles/1/index.html">${first}</a>`,
    'articles/1/index.html': `<article>${first.replace('@', '&#x40;')}<p>${bodyContact.replace('@', '&#64;')}</p><a href="${governmentFile}">官网附件</a></article>`,
    'articles/2/index.html': `<article>${second}</article>`,
    'feed.xml': `<rss><channel><item><link>${base}articles/1/</link><description>${first.replace('@', '&amp;#64;')}</description></item></channel></rss>`,
    'search-index.json': index,
    'assets/search.js': `function startSearch() {}\nstartSearch(${index.replaceAll('@', '\\u0040')}, 70)\n`,
    ...replace,
  }
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  const manifestName = 'build-manifest.json'
  const paths = Object.keys(files)
  const routes = [...paths.filter(path => !path.startsWith('assets/')), manifestName]
  const manifest = { siteBaseUrl: base, modelCallsEnabled: true, counts: { articles: 2, files: paths.length + 1, routes: routes.length },
    routes, checksumExcludes: [manifestName], files: Object.entries(files).map(([path, text]) => ({
      path, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'),
    })) }
  await writeFile(join(dir, manifestName), JSON.stringify(manifest))
  return { dir, manifest }
}

it('核验全部文本、按篇接受政务邮箱，并接受政务 CDN 的散列形文件名', async ctx => {
  const { dir } = await artifact(ctx)
  const result = await verifyPrivacy(dir, pool, {})
  expect(result).toMatchObject({ files: 7, filesScanned: 7, publicArticles: 2, emailsChecked: 9, errors: 0,
    knownPrivateIds: 0, knownOwnerMarkers: 0, knownCredentialValues: 0 })
  expect(result.contextualChecks).toBeGreaterThan(0)
  const sql = vi.mocked(pool.query).mock.calls.at(-1)?.[0]
  expect(sql).toMatch(/a\.excerpt_paragraphs,\s*a\.body_paragraphs/)
  expect(sql).toContain("to_jsonb(a)->'body_blocks'")
  expect(sql).toMatch(/FROM v_public_articles.*JOIN source_columns.*WHERE c.enabled/)
})

it('正文表格内的公开邮箱只授权所属文章', async ctx => {
  const table = `<table><tr><td>${bodyContact}</td></tr></table>`
  const { dir } = await artifact(ctx, { 'articles/1/index.html': table, 'articles/2/index.html': table })
  const tablePool = { query: async () => ({ rows: [
    { id: 1, sourceText: first, bodyBlocks: [{ type: 'table', rows: [{ cells: [{ text: bodyContact }] }] }] },
    { id: 2, sourceText: second, bodyBlocks: [{ type: 'paragraph', role: 'body', text: second, extra: bodyContact }] },
  ] }) } as unknown as Pool
  expect(await verifyPrivacy(dir, tablePool, {})).toMatchObject({ unverifiedEmails: 1, privateFiles: 0, errors: 1 })
})

it('一篇文章的联系人地址不能授权别篇文章、通用页面或被覆盖的索引字段', async ctx => {
  const { dir } = await artifact(ctx, {
    'articles/1/index.html': `<p>${bodyContact} ${unknown}</p>`,
    'articles/2/index.html': `<p>${first} ${bodyContact}</p>`,
    'index.html': `<a href="articles/2/index.html">${first}</a><p>${second} ${bodyContact}</p>`,
    'search-index.json': `[{"id":2,"excerpt":"${first}","excerpt":"${second}"}]`,
    'feed.xml': `<rss><channel><item><link>articles/2/</link><description>${first}</description></item></channel></rss>`,
  })
  expect(await verifyPrivacy(dir, pool, {})).toMatchObject({ unverifiedEmails: 8, manifestErrors: 0, errors: 8 })
})

it('固定字体 CDN 的包版本不会被误认成邮箱，相邻地址仍核验', async ctx => {
  const font = `<link rel="stylesheet" href="${fontStylesheet}">`
  const { dir } = await artifact(ctx, { 'index.html': `${font}<p>${first}</p>` })
  expect(await verifyPrivacy(dir, pool, {})).toMatchObject({ unverifiedEmails: 1, privateFiles: 0, manifestErrors: 0, errors: 1 })
})

it('品牌 SVG 可通过文本与清单核验，其他 SVG 和内容被改写的品牌 SVG 仍会拦截', async ctx => {
  const allowed = Object.fromEntries(brandAssets)
  const { dir } = await artifact(ctx, allowed)
  expect(await verifyPrivacy(dir, pool, {})).toMatchObject({ files: 9, filesScanned: 9, errors: 0 })
  const incomplete = await artifact(ctx, { [logoPath]: allowed[logoPath] })
  expect(await verifyPrivacy(incomplete.dir, pool, {})).toMatchObject({ attachmentFiles: 0, manifestErrors: 1, errors: 1 })
  const rejected = await artifact(ctx, { ...allowed, [logoPath]: '<svg><rect width="1" height="1"/></svg>', 'favicon.svg': '\uFEFF' + allowed['favicon.svg'],
    'extra.svg': allowed[logoPath] })
  expect(await verifyPrivacy(rejected.dir, pool, {})).toMatchObject({ attachmentFiles: 3, manifestErrors: 1, errors: 4 })
})

it('公开版拦截未批准的 PNG 与身份标记', async ctx => {
  const rejected = await artifact(ctx, { 'assets/extra.png': Buffer.from('unapproved'),
    'index.html': '<p>站主：赞助人测试标记</p>' })
  expect(await verifyPrivacy(rejected.dir, pool, { PRIVACY_OWNER_MARKERS: '赞助人测试标记' })).toMatchObject({
    attachmentFiles: 1, privateFiles: 1, manifestErrors: 1, errors: 3,
  })
})

it('分享图只放行已核验的 PNG 字节', async ctx => {
  const image = await readFile(new URL('../../src/site/' + ogCard.path, import.meta.url))
  const clean = await artifact(ctx, { [ogCard.path]: image })
  expect(await verifyPrivacy(clean.dir, pool, {})).toMatchObject({ errors: 0, attachmentFiles: 0 })
  const rejected = await artifact(ctx, { [ogCard.path]: Buffer.concat([image, Buffer.from('tool metadata')]) })
  expect(await verifyPrivacy(rejected.dir, pool, {})).toMatchObject({ errors: 1, attachmentFiles: 1 })
})

it('压缩搜索索引 search-data.js 按文章 ID 核验邮箱并拦截跨篇泄露', async ctx => {
  const okPayload = {
    v: 1, s: [['official-mohurd', '住建部', '住房和城乡建设部']], p: ['甲部门'], t: [], dt: [], ds: [],
    o: ['https://a.gov.cn'], n: [], l: [],
    r: [
      [1, '第一篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/1', first],
      [2, '第二篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/2', second],
    ],
  }
  const clean = await artifact(ctx, { 'assets/search-data.js': `window.__bsSearchLoad(${JSON.stringify(okPayload)})\n` })
  expect(await verifyPrivacy(clean.dir, pool, {})).toMatchObject({ errors: 0, unverifiedEmails: 0 })
  const leaked = structuredClone(okPayload)
  leaked.r[1][13] = first
  const bad = await artifact(ctx, { 'assets/search-data.js': `window.__bsSearchLoad(${JSON.stringify(leaked)})\n` })
  expect(await verifyPrivacy(bad.dir, pool, {})).toMatchObject({ unverifiedEmails: 1, errors: 1 })
})

it('通过环境变量精确核验已知值，并用上下文识别未知的标记、凭据和 CF ID', async ctx => {
  const contextualId = randomUUID().replaceAll('-', '')
  const injectedId = randomUUID().replaceAll('-', '')
  const marker = 'fixture-' + randomUUID()
  const secondMarker = 'fixture-' + randomUUID()
  const ownerAddress = contact(marker)
  const credential = randomUUID()
  const { dir } = await artifact(ctx, {
    'context.json': JSON.stringify({ cfZoneId: contextualId }),
    'owner.html': '<p>站主：测试身份</p>',
    'context-credential.txt': `Authorization: Bearer ${credential}`,
    'additional.json': JSON.stringify({ identifier: injectedId }),
    'ordinary.html': `<a href="https://${secondMarker}.example.test/">${marker}</a>`,
    'articles/2/index.html': `<p>${ownerAddress.toUpperCase()}</p>`,
  })
  const ownerPool = { query: async () => ({ rows: [{ id: 1, sourceText: `${first} ${bodyContact}` }, { id: 2, sourceText: `${second} ${ownerAddress}` }] }) } as unknown as Pool
  expect(await verifyPrivacy(dir, ownerPool, {})).toMatchObject({ privateFiles: 3, unverifiedEmails: 0, knownPrivateIds: 0, knownOwnerMarkers: 0 })
  vi.stubEnv('CF_ACCOUNT_ID', injectedId)
  vi.stubEnv('PRIVACY_CF_PRIVATE_IDS', contextualId)
  vi.stubEnv('PRIVACY_OWNER_MARKERS', `${marker.toUpperCase()},${secondMarker}`)
  ctx.onTestFinished(() => { vi.unstubAllEnvs() })
  expect(await verifyPrivacy(dir, ownerPool)).toMatchObject({ privateFiles: 5, unverifiedEmails: 0, knownPrivateIds: 2, knownOwnerMarkers: 2 })
})

it('校验清单哈希和双向文件、路由与公开文章集合，识别签名伪装和符号链接', async ctx => {
  const { dir, manifest } = await artifact(ctx, { 'disguised.html': '%PDF-1.7\nfixture',
    'inline.html': '<p><a href="data:application/pdf;base64,fixture">样例</a></p>' })
  await writeFile(join(dir, 'index.html'), '<p>改动</p>')
  await writeFile(join(dir, 'articles/2/unlisted.html'), '<p>额外页面</p>')
  await symlink('missing', join(dir, 'linked.html'))
  await writeFile(join(dir, 'unsupported.pdf'), 'synthetic fixture')
  manifest.routes.push('phantom.html')
  manifest.files.push(manifest.files[0])
  await writeFile(join(dir, 'build-manifest.json'), JSON.stringify(manifest))
  const differentPool = { query: async () => ({ rows: [{ id: 1, sourceText: first }, { id: 3, sourceText: second }] }) } as unknown as Pool
  const result = await verifyPrivacy(dir, differentPool, {})
  expect(result).toMatchObject({ articleSetErrors: 1, attachmentFiles: 4 })
  expect(result.manifestErrors).toBe(4)
})

it('CLI 异常只输出计数，退出状态为失败', () => {
  const result = spawnSync(process.execPath, ['--no-warnings', '--import', 'tsx', 'src/cli/verify-privacy.ts', '--out-dir',
    join(tmpdir(), randomUUID())], { encoding: 'utf8' })
  expect([result.status, result.stderr, JSON.parse(result.stdout)]).toEqual([1, '', { errors: 1 }])
})
