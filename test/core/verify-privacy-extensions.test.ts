import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Pool } from 'pg'
import { expect, it, type TestContext } from 'vitest'
import { verifyPrivacy } from '../../src/cli/verify-privacy.js'

const contact = (name: string) => `${name}${String.fromCharCode(64)}agency.example.test`
const intlContact = `demo${String.fromCharCode(64)}示例.测试`
const cjkUserContact = `张三${String.fromCharCode(64)}示例.测试`
const first = contact('first')
const second = contact('second')
const attFirst = contact('att-first')

const pool = {
  query: async () => ({
    rows: [
      { id: 1, sourceText: JSON.stringify(['第一篇', first, intlContact, cjkUserContact, [['附件_' + attFirst + '.pdf', 'https://a.gov.cn/1.pdf']]]) },
      { id: 2, sourceText: JSON.stringify(['第二篇', second]) },
    ],
  }),
} as unknown as Pool

async function writeBundle(ctx: TestContext, files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'construction-privacy-ext-'))
  ctx.onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const base = 'https://site.example.test/'
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  const manifestName = 'build-manifest.json'
  const paths = Object.keys(files)
  const routes = [...paths.filter(path => !path.startsWith('assets/')), manifestName]
  const manifest = {
    siteBaseUrl: base,
    modelCallsEnabled: true,
    counts: { articles: 2, files: paths.length + 1, routes: routes.length },
    routes,
    checksumExcludes: [manifestName],
    files: Object.entries(files).map(([path, text]) => ({
      path,
      bytes: Buffer.byteLength(text),
      sha256: createHash('sha256').update(text).digest('hex'),
    })),
  }
  await writeFile(join(dir, manifestName), JSON.stringify(manifest))
  return dir
}

it('search-data.js 校验元组索引 17 attachmentNames 并按 id 归属，拒绝跨篇泄露', async ctx => {
  const baseFiles = {
    'index.html': '<a href="articles/1/">第一篇</a>',
    'articles/1/index.html': `<article>${first}</article>`,
    'articles/2/index.html': `<article>${second}</article>`,
    'feed.xml': `<rss><channel><item><link>https://site.example.test/articles/1/</link><description>${first}</description></item></channel></rss>`,
  }
  const payload = {
    v: 1, s: [['official-mohurd', '住建部', '住房和城乡建设部']], p: ['甲部门'], t: [], dt: [], ds: [],
    o: ['https://a.gov.cn'], n: [], l: [],
    r: [
      [1, '第一篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 1, 0, '/1', '', -1, -1, [], [`附件_${attFirst}.pdf`]],
      [2, '第二篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/2', ''],
    ],
  }
  const okDir = await writeBundle(ctx, { ...baseFiles, 'assets/search-data.js': `window.__bsSearchLoad(${JSON.stringify(payload)})\n` })
  expect(await verifyPrivacy(okDir, pool, {})).toMatchObject({ errors: 0, unverifiedEmails: 0 })

  const leaked = structuredClone(payload)
  leaked.r[1][17] = [`泄露_${attFirst}.pdf`]
  const badDir = await writeBundle(ctx, { ...baseFiles, 'assets/search-data.js': `window.__bsSearchLoad(${JSON.stringify(leaked)})\n` })
  expect(await verifyPrivacy(badDir, pool, {})).toMatchObject({ unverifiedEmails: 1, errors: 1 })
})

it('featured/feed.xml 与 daily/feed.xml 按 RSS item 链接归属核验邮箱', async ctx => {
  const baseFiles = {
    'index.html': '<a href="articles/1/">第一篇</a>',
    'articles/1/index.html': `<article>${first}</article>`,
    'articles/2/index.html': `<article>${second}</article>`,
    'feed.xml': `<rss><channel><item><link>https://site.example.test/articles/1/</link><description>${first}</description></item></channel></rss>`,
    'featured/feed.xml': `<rss><channel><item><link>https://site.example.test/articles/1/</link><description>${first}</description></item></channel></rss>`,
    'daily/feed.xml': `<rss><channel><item><link>https://site.example.test/articles/2/</link><description>${second}</description></item></channel></rss>`,
  }
  const okDir = await writeBundle(ctx, baseFiles)
  expect(await verifyPrivacy(okDir, pool, {})).toMatchObject({ errors: 0, unverifiedEmails: 0 })

  const badDir = await writeBundle(ctx, {
    ...baseFiles,
    'featured/feed.xml': `<rss><channel><item><link>https://site.example.test/articles/2/</link><description>${first}</description></item></channel></rss>`,
  })
  expect(await verifyPrivacy(badDir, pool, {})).toMatchObject({ unverifiedEmails: 1, errors: 1 })
})

it('search-data.js 共享字典 pi/oi 跨篇复用时仍对每篇独立核验归属，且识别国际化邮箱与精确 RSS 集合', async ctx => {
  const baseFiles = {
    'index.html': '<a href="articles/1/">第一篇</a>',
    'articles/1/index.html': `<article>${first} ${intlContact}</article>`,
    'articles/2/index.html': `<article>${second}</article>`,
    'feed.xml': `<rss><channel><item><link>https://site.example.test/articles/1/</link><description>${first}</description></item></channel></rss>`,
  }
  const sharedPubPayload = {
    v: 1, s: [['official-mohurd', '住建部', '住房和城乡建设部']], p: [`甲部门 ${first}`], t: [], dt: [], ds: [],
    o: ['https://a.gov.cn'], n: [], l: [],
    r: [
      [1, '第一篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/1', ''],
      [2, '第二篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/2', ''],
    ],
  }
  const badSharedPub = await writeBundle(ctx, {
    ...baseFiles,
    'assets/search-data.js': `window.__bsSearchLoad(${JSON.stringify(sharedPubPayload)})\n`,
  })
  expect(await verifyPrivacy(badSharedPub, pool, {})).toMatchObject({ unverifiedEmails: 1, errors: 1 })

  const sharedOriginPayload = {
    v: 1, s: [['official-mohurd', '住建部', '住房和城乡建设部']], p: ['甲部门'], t: [], dt: [], ds: [],
    o: [`https://a.gov.cn ${intlContact}`], n: [], l: [],
    r: [
      [1, '第一篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/1', ''],
      [2, '第二篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/2', ''],
    ],
  }
  const badSharedOrigin = await writeBundle(ctx, {
    ...baseFiles,
    'assets/search-data.js': `window.__bsSearchLoad(${JSON.stringify(sharedOriginPayload)})\n`,
  })
  expect(await verifyPrivacy(badSharedOrigin, pool, {})).toMatchObject({ unverifiedEmails: 1, errors: 1 })

  const badFeedName = await writeBundle(ctx, {
    ...baseFiles,
    'other/feed.xml': `<rss><channel><item><link>https://site.example.test/articles/1/</link><description>${first}</description></item></channel></rss>`,
  })
  expect(await verifyPrivacy(badFeedName, pool, {})).toMatchObject({ unverifiedEmails: 1 })

  const realisticDaily = await writeBundle(ctx, {
    ...baseFiles,
    'daily/feed.xml': `<rss><channel><item><title>日报</title><link>https://site.example.test/daily/2026-12-10/</link><description>&lt;p&gt;无联系邮箱的公开摘要&lt;/p&gt;</description></item></channel></rss>`,
  })
  expect(await verifyPrivacy(realisticDaily, pool, {})).toMatchObject({ errors: 0, unverifiedEmails: 0 })

  const leakedDaily = await writeBundle(ctx, {
    ...baseFiles,
    'daily/feed.xml': `<rss><channel><item><title>日报</title><link>https://site.example.test/daily/2026-12-10/</link><description>${intlContact}</description></item></channel></rss>`,
  })
  expect(await verifyPrivacy(leakedDaily, pool, {})).toMatchObject({ unverifiedEmails: 1, errors: 1 })

  const cjkSharedPub = {
    v: 1, s: [['official-mohurd', '住建部', '住房和城乡建设部']], p: [`甲部门 ${cjkUserContact}`], t: [], dt: [], ds: [],
    o: ['https://a.gov.cn'], n: [], l: [],
    r: [
      [1, '第一篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/1', ''],
      [2, '第二篇', 0, 0, '2026-12-10', 0, -1, -1, [], [], 0, 0, '/2', ''],
    ],
  }
  const badCjkShared = await writeBundle(ctx, {
    ...baseFiles,
    'assets/search-data.js': `window.__bsSearchLoad(${JSON.stringify(cjkSharedPub)})\n`,
  })
  expect(await verifyPrivacy(badCjkShared, pool, {})).toMatchObject({ unverifiedEmails: 1, errors: 1 })

  const cjkAllowed = await writeBundle(ctx, {
    ...baseFiles,
    'articles/1/index.html': `<article>${first} ${cjkUserContact}</article>`,
  })
  expect(await verifyPrivacy(cjkAllowed, pool, {})).toMatchObject({ errors: 0, unverifiedEmails: 0 })

  const cjkLeakedPage = await writeBundle(ctx, {
    ...baseFiles,
    'index.html': `<a href="articles/1/">第一篇</a><p>${cjkUserContact}</p>`,
  })
  expect(await verifyPrivacy(cjkLeakedPage, pool, {})).toMatchObject({ unverifiedEmails: 1, errors: 1 })
})
