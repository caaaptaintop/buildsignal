import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { load } from 'cheerio'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { coreTracks, docTypes, domainTags, generalDomains, type PublicArticle, type SiteDataSnapshot } from '../../src/contracts/index.js'
import { verifyRemoteDeployment } from '../../src/publish/verify.js'
import { cleanAiText, isFeatured, prepareAi, tagSlugs } from '../../src/site/ai.js'
import { clustersPage, dailyPage } from '../../src/site/ai-pages.js'
import { buildSite } from '../../src/site/build.js'
import { sourceGroups } from '../../src/site/layout.js'
import { dateMark, detailPage, rss } from '../../src/site/pages.js'
import { sponsorAssets } from '../../src/site/sponsor.js'
import { applyLimit } from '../../src/shared/reading-policy.js'
import { brandName, ogCard } from '../../src/site/brand.js'
import { siteResponse } from '../publish/fixture.js'

const processCopy = /严格按原文发布|不存储或中转|采集时间|重要性\s*\d+\s*分|个成员/
const external = '[rel="canonical"], [href^="https://cdn.jsdmirror.com"], a[target="_blank"]'

const fixture = fileURLToPath(new URL('../fixtures/sample-site-snapshot.json', import.meta.url))
const classified: SiteDataSnapshot = JSON.parse(await readFile(fixture, 'utf8'))
const sample: SiteDataSnapshot = { ...classified, modelCallsEnabled: false,
  articles: classified.articles.map(({ decision, ai, ...article }) => article) }
const snapshot = { ...sample, siteBaseUrl: 'https://static.example/sub/site' }
const filesAt = (dir: string, path: string) => readFile(join(dir, path), 'utf8')
const pageCount = (n: number, size: number) => Math.max(1, Math.ceil(n / size))
const publicBase = snapshot.siteBaseUrl + '/'
let temp: string, out: string
let manifest: Awaited<ReturnType<typeof buildSite>>

beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), 'construction-site-'))
  out = join(temp, 'site')
  manifest = await buildSite(snapshot, { outDir: out, pageSize: 10 })
})
afterAll(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

// 站内链接用目录地址，落到磁盘上的 index.html。
function targetFile(page: string, url: string) {
  const target = posix.join(posix.dirname(page), url.split(/[?#]/)[0])
  return /(?:^\.|\/)$/.test(target) ? posix.join(target, 'index.html') : target
}

async function listIds(dir: string, prefix: string, articles: PublicArticle[], pageSize: number) {
  const ids: number[] = []
  for (let p = 1; p <= pageCount(articles.length, pageSize); p++) {
    const path = prefix + (p === 1 ? '' : 'page/' + p + '/') + 'index.html'
    const $ = load(await filesAt(dir, path))
    const links = $('#static-list .headline').map((_, a) => {
      const target = posix.join(posix.dirname(path), $(a).attr('href')!)
      expect(target).toMatch(/^articles\/\d+\/$/)
      return Number(target.split('/')[1])
    }).get()
    expect(links).toHaveLength(articles.slice((p - 1) * pageSize, p * pageSize).length)
    ids.push(...links)
  }
  const ordered = [...articles].sort((a,b) => b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id)
  expect(ids).toEqual(ordered.map(a => a.id))
  expect(new Set(ids).size).toBe(articles.length)
}

it('详情转义正文块文本、保留表头跨行列，并拒绝结构外字段', async () => {
  const article = snapshot.articles.find(a => a.bodyStatus === 'ok')!
  const marker = '<img src=x onerror=alert(1)>'
  const dir = join(temp, 'formatted-body')
  const data: SiteDataSnapshot = { ...snapshot, articles: snapshot.articles.map(a => a !== article ? a : { ...a, bodyBlocks: [
    { type: 'heading', level: 2, text: '一级标题' },
    { type: 'heading', level: 3, text: '二级标题' },
    { type: 'heading', level: 4, text: '三级标题' },
    { type: 'paragraph', role: 'body', text: marker },
    { type: 'table', caption: marker, rows: [
      { cells: [{ text: '指标', header: true, colspan: 2 }] },
      { cells: [{ text: marker, rowspan: 2, align: 'right' }, { text: '第一行' }] },
      { cells: [{ text: '第二行' }] },
    ] },
    { type: 'list', ordered: true, items: [marker] },
    { type: 'blockquote', paragraphs: [marker] },
  ] }) }
  await buildSite(data, { outDir: dir })
  const path = `articles/${article.id}/index.html`
  const original = await filesAt(dir, path)
  const $ = load(original)
  expect($('.article-body h3, .article-body h4, .article-body h5').map((_, h) => h.tagName).get()).toEqual(['h3','h4','h5'])
  expect($('.table-wrap thead th[colspan="2"]').text()).toBe('指标')
  expect($('.table-wrap tbody td[rowspan="2"].doc-align-right').text()).toBe(marker)
  expect($('.doc-table caption, .doc-p, .doc-list li, .doc-quote p').map((_, el) => $(el).text()).get()).toEqual(Array(4).fill(marker))
  expect($('.article-body img, .article-body [style], .article-body [onerror]')).toHaveLength(0)
  for (const block of [{ type: 'html', text: marker }, { type: 'heading', level: 1, text: '坏标题' },
    { type: 'paragraph', role: 'body', text: '正文', style: 'color:red' },
    { type: 'table', rows: [{ cells: [{ text: '格', colspan: '-1', align: 'justify' }] }] }]) {
    const corrupted = { ...data, articles: data.articles.map(a => a.id === article.id
      ? { ...a, bodyBlocks: [block] } : a) } as SiteDataSnapshot
    await expect(buildSite(corrupted, { outDir: dir })).rejects.toThrow('文章结构化正文无效')
  }
  expect(await filesAt(dir, path)).toBe(original)
})

it('历史 13 标签在首页、精选、专题、详情和搜索索引统一截断并隐藏关注点', async () => {
  const primary = classified.articles.find(a => a.decision?.tier === 'L2' && a.ai)!
  const legacy = classified.articles.find(a => !a.decision && !a.title.includes('一图读懂'))!
  const oldTags = domainTags.slice(0, 13)
  const legacyOrder = ['质量安全', '房地产管理', '市政公用', ...oldTags.filter(tag =>
    !['质量安全','房地产管理','市政公用'].includes(tag))] as const
  const reason = '核心赛道直通 · 价值期望达到高价值阈值'
  const data = { ...classified, articles: classified.articles.map(a => {
    if (a.id === primary.id) return { ...a, decision: { ...a.decision!, tierReason: reason,
      domainTags: oldTags, coreTracks: [...coreTracks],
      domainTagProbs: { ...Object.fromEntries(oldTags.filter(tag => tag !== 'BIM与数字住建').map(tag => [tag, 0.75])),
        房地产管理: 0.97, 智能建造: 0.93 }, coreTrackProbs: { BIM与数字住建: 0.94 },
    }, ai: { ...a.ai!, importanceReason: reason } }
    if (a.id === legacy.id) return { ...a, ai: { ...primary.ai!, importanceScore: 30, tags: [...legacyOrder] } }
    return a
  }) }
  const dir = join(temp, 'limited-tags')
  await buildSite(data, { outDir: dir, pageSize: 100 })
  const rows = JSON.parse(await filesAt(dir, 'search-index.json'))
  const expected = ['房地产管理', 'BIM与数字住建', '智能建造']
  expect(rows.find((row: { id: number }) => row.id === primary.id)).toMatchObject({
    domainTags: expected, coreTracks: expected.slice(1),
  })
  expect(rows.find((row: { id: number }) => row.id === legacy.id).domainTags).toEqual(legacyOrder.slice(0, 3))
  expect(rows.every((row: { domainTags: string[]; coreTracks: string[]; importanceReason?: string }) =>
    row.domainTags.length <= 3 && row.coreTracks.every(tag => row.domainTags.includes(tag)) && !('importanceReason' in row))).toBe(true)
  const detailRoute = `articles/${primary.id}/index.html`
  for (const route of ['index.html', 'featured/index.html', detailRoute]) {
    const html = await filesAt(dir, route), $ = load(html)
    const scope = route === detailRoute ? $('.detail-meta')
      : $(`#static-list a.headline[href="${route === 'index.html' ? '' : '../'}articles/${primary.id}/"]`).closest('.row')
    expect(scope.find('.tag').map((_, el) => $(el).text()).get()).toEqual(expected)
    expect($('main').text()).not.toMatch(/关注点|核心赛道直通|价值期望达到高价值阈值/)
  }
  const $tags = load(await filesAt(dir, 'tags/index.html'))
  for (const tag of domainTags) {
    const slug = tagSlugs[tag]
    const count = rows.filter((row: { domainTags: string[] }) => row.domainTags.includes(tag)).length
    expect($tags(`a[href="${slug}/"]`).closest('.directory-card').find('small').text()).toBe(`${count} 篇`)
    const $listing = load(await filesAt(dir, `tags/${slug}/index.html`))
    expect($listing('#static-list .row')).toHaveLength(count)
    expect($listing(`#static-list a.headline[href="../../articles/${primary.id}/"]`).length > 0).toBe(expected.includes(tag))
  }
})

it('首页和各部门按发布日期及数字 ID 降序，分页完整并与计数一致', async () => {
  await listIds(out, '', snapshot.articles, 10)
  for (const s of snapshot.sources) {
    const items = snapshot.articles.filter(a => a.sourceId === s.sourceId)
    const prefix = 'sources/' + s.sourceId + '/'
    await listIds(out, prefix, items, 10)
    for (const c of s.columns) expect(manifest.routes.some(route => route.startsWith(prefix + c.columnId + '/'))).toBe(false)
  }
})

it('同日跨页边界同时覆盖全站和部门，拒绝乱序和重复 ID', async () => {
  const src = sample.articles[0]
  const rows = Array.from({ length: 21 }, (_, n) => ({ ...src, id: 21 - n }))
  const source = sample.sources.find(s => s.sourceId === src.sourceId)!
  const col = source.columns.find(c => c.columnId === src.columnId)!
  const data = { ...snapshot, articles: rows, sources: [{ ...source, columns: [{ ...col, articleCount: rows.length }] }] }
  const dir = join(temp, 'boundary')
  await buildSite(data, { outDir: dir, pageSize: 10 })
  for (const prefix of ['', 'sources/' + src.sourceId + '/']) {
    await listIds(dir, prefix, rows, 10)
  }
  const old = await filesAt(dir, 'build-manifest.json')
  for (const articles of [[...rows].reverse(), [rows[0], ...rows.slice(0,-1)],
    [{ ...rows[0], publishedAt: '2000-01-01' }, ...rows.slice(1)]]) {
    await expect(buildSite({ ...data, articles }, { outDir: dir })).rejects.toThrow(/排序|重复/)
  }
  expect(await filesAt(dir, 'build-manifest.json')).toBe(old)
})

function detail(html: string, a: PublicArticle) {
  const $ = load(html)
  const limited = structuredClone(a)
  applyLimit(limited)
  const docType = limited.decision?.docType ?? limited.officialClassification?.docType ?? ''
  expect($('h1').text()).toBe(a.title)
  expect($('.detail-meta').text()).toContain(docType ? `${a.sourceShortName} · ${docType}` : a.sourceShortName)
  expect($('.detail-meta .doc-type').text()).toBe(docType)
  expect($('.crumb').text()).toContain(a.sourceShortName)
  expect($('.detail-meta time').attr('datetime')).toBe(a.publishedAt)
  expect($('dl')).toHaveLength(0)
  expect($('[data-back]').attr('href')).toBe(`../../sources/${a.sourceId}/`)
  expect($('.crumb a').map((_, el) => $(el).attr('href')).get()).toEqual([
    '../../', '../../sources/' + a.sourceId + '/',
  ])
  const links = $('.detail-actions a[target="_blank"], .attachments a[target="_blank"]').toArray()
  expect(links.map(el => [$(el).text(), $(el).attr('href'), $(el).attr('rel')])).toEqual([
    ['查看官网原文 ↗', a.originalUrl, 'noopener noreferrer'],
    ...a.attachments.map(f => [f.name, f.url, 'noopener noreferrer']),
  ])
  if (a.attachments.length) {
    expect($('.attachments h2').text()).toBe('附件')
    expect($('.attachments').nextAll('.article-body')).toHaveLength($('.article-body').length)
  }
  if (!limited.readingLimit) {
    expect($('.article-body > :not(h2)').map((_, el) => $(el).text()).get()).toEqual(a.bodyStatus === 'media_only'
      ? [] : (a.bodyParagraphs ?? a.excerptParagraphs))
  }
  expect($('img[src], img[srcset]')).toHaveLength(1)
  expect($('header .brand > img')).toHaveLength(1)
  expect($('iframe, object, embed, script:not([src]):not([type="speculationrules"]):not([data-theme-init]):not([type="application/ld+json"])')).toHaveLength(0)
  const ld = $('script[type="application/ld+json"]').map((_, el) => JSON.parse($(el).text())).get()
  expect(ld.map((item: { '@type': string }) => item['@type'])).toEqual(['Article', 'BreadcrumbList'])
  expect(ld[0]).toMatchObject({ datePublished: a.publishedAt + 'T00:00:00+08:00', isBasedOn: a.originalUrl })
  expect($('meta[property="article:published_time"]').attr('content')).toBe(a.publishedAt + 'T00:00:00+08:00')
  expect(Array.from($('meta[name="description"]').attr('content')!).length).toBeGreaterThanOrEqual(15)
  expect($('main#main').attr('tabindex')).toBe('-1')
  expect($('.main-nav [aria-current]')).toHaveLength(0)
  expect($('.site-footer').text()).not.toContain('更新于')
  expect($('#theme-toggle').attr('aria-pressed')).toBe('false')
  expect($('script[data-theme-init]')).toHaveLength(1)
  expect($('head > script[data-theme-init]').text()).toBe("try{const t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t}catch{}")
  expect($('.mast-tools > #theme-toggle').attr('aria-label')).toBe('暗色模式')
}

it('逐篇验证独立导读、原文日期、段落或纯图提示、全部附件和返回导航', async () => {
  for (const a of snapshot.articles) detail(await filesAt(out, 'articles/' + a.id + '/index.html'), a)
})

it('正交筛选、索引、专题和详情沿用同一分类，按 L2 与原文分层', async () => {
  const dir = join(temp, 'classified')
  const report = await buildSite(classified, { outDir: dir, pageSize: 10 })
  const page = async (path: string) => load(await filesAt(dir, path))
  const $home = await page('index.html')
  const labels = (selector: string) => $home(selector).map((_, el) => $home(el).text()).get()
  const groups = sourceGroups(classified.sources).map(([name]) => name)
  expect(labels('#doc-type option')).toEqual(['全部类型', ...docTypes])
  expect(labels('#tag option')).toEqual(['全部领域', ...coreTracks, ...generalDomains])
  expect($home('#tag optgroup').map((_, el) => $home(el).attr('label')).get()).toEqual(['核心重点赛道', '通用住建领域'])
  expect(labels('.filter-options label')).toEqual(['只看征求意见', '仅看精选', '仅含附件'])
  expect($home('#source optgroup').map((_, el) => $home(el).attr('label')).get()).toEqual(groups)
  expect(labels('#source-panel h2')).toEqual(groups)
  expect($home('.doc-type').map((_, el) => $home(el).text()).get()).toEqual(expect.arrayContaining(docTypes.filter(t => t !== '公共服务')))
  expect($home('.doc-stage.consultation').text()).toBe('征求意见')
  expect($home('.doc-stage.interpretation').length).toBeLessThanOrEqual(1)
  const $sources = await page('sources/index.html')
  expect($sources('.directory-group h2').map((_, el) => $sources(el).text()).get()).toEqual(groups)
  expect($sources('.column-links, .directory-columns')).toHaveLength(0)
  expect(report.routes.some(route => /^sources\/[^/]+\/(?!page\/)[^/]+\//.test(route))).toBe(false)

  const entries = classified.articles.filter(a => a.decision)
  const prepared = prepareAi(classified.articles, [], [])
  expect([...prepared.byDocType.keys()]).toEqual([...docTypes])
  for (const [type, records] of prepared.byDocType) expect(records).toEqual(entries.filter(a => a.decision!.docType === type))
  const featured = entries.filter(a => a.decision!.tier === 'L2')
  expect(prepared.featured).toEqual(featured)
  await listIds(dir, 'featured/', featured, 10)
  await listIds(dir, 'tags/green-building/', [...entries.filter(a => a.decision!.domainTags.includes('绿色建筑')),
    ...classified.articles.filter(a => a.id === 28)], 10)
  await listIds(dir, 'tags/construction-market-qualifications/', [], 10)
  const $tags = await page('tags/index.html')
  const green = $tags('a[href="green-building/"]').closest('article')
  expect(green.find('small').text()).toBe('3 篇')
  expect(green.find('.latest-title').text()).toBe(entries[0].title)
  const $featured = await page('featured/index.html')
  for (const article of entries) {
    const path = `articles/${article.id}/index.html`
    const html = await filesAt(dir, path)
    detail(html, article)
    const $ = load(html)
    const limited = structuredClone(article)
    applyLimit(limited)
    if (limited.readingLimit) continue
    const card = $home(`#static-list a.headline[href="articles/${article.id}/"]`).closest('li')
    expect(card.find('.row-meta .doc-type').text()).toBe(article.decision!.docType)
    expect(card.find('.tag').map((_, el) => $home(el).text()).get()).toEqual(article.decision!.domainTags)
    expect(card.find('.core-track').map((_, el) => $home(el).text()).get()).toEqual(article.decision!.coreTracks)
    expect($('.detail-meta .core-track').map((_, el) => $(el).text()).get()).toEqual(article.decision!.coreTracks)
    if (article.ai) {
      expect($('.ai-note h2').text()).toBe('AI 摘要')
      expect($('.ai-note .ai-summary').text()).toBe(article.ai.summary)
      expect($('.ai-note li').map((_, el) => $(el).text()).get()).toEqual(article.ai.keyPoints)
      expect($('.ai-note').text()).not.toContain('关注点')
      expect($('.ai-note').next().is('.detail-actions')).toBe(true)
      expect(card.find('.row-summary').text()).toBe(article.ai.summary)
      expect($featured(`a.headline[href="../articles/${article.id}/"]`).closest('li').find('.reason')).toHaveLength(0)
      if (article.ai.attachmentUsed) {
        expect(article.ai.summary.length).toBeGreaterThan(200)
        expect($('.attachment-status, .attachment-notes')).toHaveLength(0)
      }
    } else {
      expect($('.ai-note')).toHaveLength(0)
      expect(card.find('.row-summary')).toHaveLength(0)
      if (article.bodyStatus === 'ok') {
        expect($('.article-body p').text().length).toBeGreaterThan(700)
        expect($('.article-body p').last().text()).toBe(article.bodyParagraphs!.at(-1))
      }
    }
  }

  const rows = JSON.parse(await filesAt(dir, 'search-index.json'))
  const searchJs = await filesAt(dir, 'assets/search.js')
  const searchDataJs = await filesAt(dir, 'assets/search-data.js')
  expect(Buffer.byteLength(searchJs)).toBeLessThan(20_000)
  expect(searchDataJs.startsWith('window.__bsSearchLoad(')).toBe(true)
  const payload = JSON.parse(searchDataJs.slice('window.__bsSearchLoad('.length, searchDataJs.lastIndexOf(')')))
  const unpacked = runInNewContext(searchJs + '\nunpackSearchData(payload)', { payload })
  expect(unpacked).toEqual(rows)
  const search = runInNewContext(searchJs + '\nprepareSearch(rows)', { rows })
  for (const a of entries) {
    const limited = structuredClone(a)
    applyLimit(limited)
    if (limited.readingLimit) continue
    const row = rows.find((r: { id: number }) => r.id === a.id)
    const decision = a.decision!
    expect(row).toMatchObject({ docType: decision.docType, docStage: decision.docStage, tier: decision.tier,
      domainTags: decision.domainTags, coreTracks: decision.coreTracks, hasAiSummary: Boolean(a.ai) })
    expect(search([a.sourceShortName, decision.docType, decision.domainTags[0]], {
      docType: decision.docType, tag: decision.domainTags[0] }, { source: a.sourceId })).toContain(row)
    expect(row).not.toHaveProperty('bodyParagraphs')
    expect(row).not.toHaveProperty('excerpt')
    expect(row).not.toHaveProperty('columnName')
  }
  expect(search([], { featured: true }, {})).toEqual(rows.filter((r: { tier: string }) => r.tier === 'L2'))
  expect(search([], { featured: true, consultation: true, docType: '政策法规' }, {}).map((r: { id: number }) => r.id)).toEqual([35])
  expect(search([], { featured: true, att: true, tag: '智能建造' }, {}).map((r: { id: number }) => r.id)).toEqual([31])
  expect(search(['工作安排'], {}, {}).map((r: { id: number }) => r.id)).toEqual([31])
  expect(search(['全文末段'], {}, {})).toEqual([])
})

it('有分类、无总结时继续出专题和精选，决策层级优先于历史分数', async () => {
  const articles = classified.articles.map(({ ai, ...article }) => article)
  const report = await buildSite({ ...classified, articles }, { outDir: join(temp, 'classification-only') })
  expect(report.ai).toMatchObject({ enrichedArticles: 0, featuredArticles: 2, tags: 3 })
  expect(report.routes).toContain('tags/index.html')
  const legacyAi = classified.articles.find(a => a.id === 31)!.ai!
  const l1 = { ...articles.find(a => a.id === 34)!, ai: legacyAi }
  expect(isFeatured(l1)).toBe(false)
  const legacy = { ...l1, decision: undefined, ai: { ...legacyAi, tags: ['政策法规', '智能建造'] } }
  const ai = prepareAi([legacy, l1], [], [])
  expect(ai.featured).toEqual([legacy])
  expect(ai.byTag.get('智能建造')).toEqual([legacy])
  expect(ai.byTag.get('绿色建筑')).toEqual([l1])
})

it('RSS 为合法 XML，逐项核对链接、时间、原文与附件及顺序', async () => {
  const xml = await filesAt(out, 'feed.xml')
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
  execFileSync('xmllint', ['--nonet', '--noout', '-'], { input: xml })
  const $ = load(xml, { xmlMode: true })
  expect($('rss').attr('version')).toBe('2.0')
  expect($('channel > title').text()).toBe('筑 · BuildSignal')
  expect($('channel > link').text()).toBe(publicBase)
  expect($('lastBuildDate').text()).toBe(new Date(manifest.generatedAt).toUTCString())
  expect($('item')).toHaveLength(snapshot.articles.length)
  $('item').each((i, el) => {
    const item = $(el), a = snapshot.articles[i]
    expect(item.find('title').text()).toBe(a.title)
    expect(item.find('link').text()).toBe(publicBase + 'articles/' + a.id + '/')
    expect(item.find('guid').text()).toBe(item.find('link').text())
    expect(Date.parse(item.find('pubDate').text())).toBe(Date.parse(a.publishedAt + 'T00:00:00+08:00'))
    const desc = load(item.find('description').text())
    expect(desc('a').map((_, link) => desc(link).attr('href')).get()).toEqual([a.originalUrl, ...a.attachments.map(f => f.url)])
    const limited = structuredClone(a)
    applyLimit(limited)
    if (!limited.readingLimit) for (const p of a.excerptParagraphs) expect(desc('body').text()).toContain(p)
  })
})

it('RSS 只发布最新 100 篇，404 和 _headers 进入清单但 404 不进站点地图', async () => {
  const xml = rss(Array.from({ length: 101 }, () => snapshot.articles[0]), new URL(publicBase), snapshot.generatedAt)
  expect(load(xml, { xmlMode: true })('item')).toHaveLength(100)
  expect(manifest.routes).toEqual(expect.arrayContaining(['404.html', '_headers']))
  const notFound = load(await filesAt(out, '404.html'))
  expect(notFound('meta[name="robots"]').attr('content')).toBe('noindex')
  expect(notFound('link[href*="assets/style.css"]').attr('href')).toMatch(/^\/sub\/site\/assets\/style\.css\?v=/)
  expect(notFound('form[role="search"]').attr('action')).toBe('/sub/site/search/')
  expect(await filesAt(out, '_headers')).toContain('Cache-Control: public, max-age=31536000, immutable')
  expect(await filesAt(out, 'sitemap.xml')).not.toContain('404.html')
})

it('零模型离线索引仅保留检索字段、附件数量和详情路径，并无损压缩到 search-data.js', async () => {
  const rows = JSON.parse(await filesAt(out, 'search-index.json'))
  expect(rows).toHaveLength(snapshot.articles.length)
  for (let i = 0; i < rows.length; i++) {
    const a = snapshot.articles[i]
    expect(rows[i]).toMatchObject({
      id: a.id, title: a.title, publisher: a.publisher, sourceId: a.sourceId, sourceShortName: a.sourceShortName,
      sourceName: a.sourceName, publishedAt: a.publishedAt, bodyStatus: a.bodyStatus,
      docStage: null, coreTracks: [], tier: null, hasAiSummary: false, isPriority: false,
      attachmentCount: a.attachments.length, originalUrl: a.originalUrl, url: 'articles/' + a.id + '/',
    })
    expect(rows[i]).not.toHaveProperty('bodyParagraphs')
    expect(rows[i]).not.toHaveProperty('excerpt')
  }
  const client = await readFile(new URL('../../src/site/search.js', import.meta.url), 'utf8')
  const searchDataJs = await filesAt(out, 'assets/search-data.js')
  const payload = JSON.parse(searchDataJs.slice('window.__bsSearchLoad('.length, searchDataJs.lastIndexOf(')')))
  expect(runInNewContext(client + '\nunpackSearchData(payload)', { payload })).toEqual(rows)
  const search = runInNewContext(client + '\nprepareSearch(rows)', { rows })
  for (const row of rows) {
    const words = [row.title.slice(0, 2), row.publisher.slice(-2), row.sourceShortName]
      .join(' ').toLowerCase().trim().split(/\s+/)
    const scope = { source: row.sourceId }
    expect(search(words, {}, scope)).toContain(row)
    expect(search([...words, '无此检索词xyz'], {}, scope)).toEqual([])
    expect(search(words, { docType: '政策法规' }, scope)).toEqual([])
    expect(search(words, { source: 'other-source' }, scope)).toEqual([])
  }
  for (const path of ['index.html','search/index.html']) {
    const $ = load(await filesAt(out, path))
    const script = $('script[src*="assets/search.js"]')
    expect(posix.join(posix.dirname(path), script.attr('src')!.split('?')[0])).toBe('assets/search.js')
    expect(posix.join(posix.dirname(path), script.attr('data-search-data')!.split('?')[0])).toBe('assets/search-data.js')
    expect(script.attr('data-search-data')!.split('?v=')[1]).toBe(createHash('sha256').update(searchDataJs).digest('hex'))
    expect($('#static-list .headline').length).toBeGreaterThan(0)
  }
})

it('清单总数、分主体与栏目计数、文件字节与 SHA-256 可逐一从磁盘复算，站内资源均相对可达', async () => {
  const paths = (await readdir(out, { recursive: true, withFileTypes: true })).filter(f => f.isFile())
    .map(f => posix.relative(out, join(f.parentPath, f.name))).sort()
  const html = paths.filter(p => p.endsWith('.html'))
  const columns = snapshot.sources.flatMap(s => s.columns)
  let pages = pageCount(snapshot.articles.length, 10) * 2 + 2 + snapshot.articles.length
  for (const s of snapshot.sources) pages += pageCount(snapshot.articles.filter(a => a.sourceId === s.sourceId).length, 10)
  const { manifestFile, ...stored } = manifest
  expect(stored).toEqual(JSON.parse(await filesAt(out, 'build-manifest.json')))
  expect(manifest).toMatchObject({ schemaVersion: 1, modelCallsEnabled: false, pageSize: 10,
    siteBaseUrl: snapshot.siteBaseUrl, snapshotGeneratedAt: snapshot.generatedAt, counts: {
      pages, routes: pages + 8, files: paths.length, sources: snapshot.sources.length, articles: snapshot.articles.length,
      columns: columns.length, mediaOnlyArticles: snapshot.articles.filter(a => a.bodyStatus === 'media_only').length,
      totalAttachments: snapshot.articles.reduce((n,a) => n + a.attachments.length, 0),
    } })
  expect(html).toHaveLength(pages + 1)
  expect([...manifest.routes].sort()).toEqual(paths.filter(p => !p.startsWith('assets/')))
  const $home = load(await filesAt(out, 'index.html'))
  const sourceCount = `${snapshot.sources.length} 个部门信源`
  expect($home('main > .page-heading').text()).toBe('全部动态')
  expect($home('main').text()).not.toContain(sourceCount)
  expect($home('.site-footer').text()).toContain(sourceCount)
  const css = await filesAt(out, 'assets/style.css')
  expect(css).not.toMatch(/\bdata:/) // 内嵌图片会被隐私核验当作附件，整站停发
  expect(css).toMatch(/\.brand-en\s*\{[^}]*font:\s*600 16px\/1 var\(--font-ui\)/)
  for (const path of ['index.html', `articles/${snapshot.articles[0].id}/index.html`]) {
    const $ = load(await filesAt(out, path))
    expect($('title').text()).toMatch(/ · 筑 · BuildSignal$/)
    expect($('.brand').text().trim()).toBe('筑 BuildSignal')
    expect($('.brand').attr('aria-label')).toBe('筑 · BuildSignal')
    expect($('.brand > span:not([hidden])').text()).toBe('BuildSignal')
    expect($('.brand > [hidden]').text()).toBe('筑')
    expect($('.brand-zh, .brand-dot, .brand-divider')).toHaveLength(0)
    expect($('.site-footer').text()).toContain('筑 · BuildSignal')
    expect($('link[type="application/rss+xml"]').attr('title')).toBe('筑 · BuildSignal')
    expect(posix.join(posix.dirname(path), $('.brand img').attr('src')!)).toBe('assets/logo.svg')
    expect(posix.join(posix.dirname(path), $('link[rel="icon"][type="image/svg+xml"]').attr('href')!)).toBe('favicon.svg')
  }
  for (const path of ['favicon.svg', 'assets/logo.svg']) {
    const svg = await filesAt(out, path)
    const $ = load(svg, { xmlMode: true })
    expect($('svg').attr('viewBox')).toBe('0 0 32 32')
    expect($('svg > g').map((_, el) => $(el).attr('id')).get()).toEqual(['layer-architecture', 'layer-signal'])
    expect($('#layer-architecture').attr('fill')).toBe('none')
    expect($('#layer-architecture').attr('stroke')).toBe('#27323D')
    expect(Number($('#layer-architecture').attr('stroke-width'))).toBeGreaterThanOrEqual(1.6)
    expect(Number($('#layer-architecture').attr('stroke-width'))).toBeLessThanOrEqual(1.75)
    expect($('#layer-signal').attr('fill')).toBe('#B43B2A')
    expect($('#layer-signal > circle, #layer-signal > path')).toHaveLength(2)
    expect($('rect, image, script')).toHaveLength(0)
    expect($('style').text().includes('prefers-color-scheme: dark')).toBe(path === 'favicon.svg')
  }
  expect(manifest.sourceStats).toEqual(snapshot.sources.map(s => ({
    sourceId: s.sourceId, name: s.name, articles: snapshot.articles.filter(a => a.sourceId === s.sourceId).length,
    columns: s.columns.map(c => ({ columnId: c.columnId, name: c.name, articles: c.articleCount })),
  })))
  const allFiles = [...manifest.files, manifestFile]
  expect(allFiles.map(f => f.path).sort()).toEqual(paths)
  for (const f of allFiles) {
    const blob = await readFile(join(out, f.path))
    expect(f.bytes).toBe(blob.byteLength)
    expect(f.sha256).toBe(createHash('sha256').update(blob).digest('hex'))
  }
  for (const path of paths) if (!sponsorAssets.has(path) && path !== ogCard.path && path !== 'robots.txt' && path !== '_headers') expect(path).toMatch(/\.(html|css|js|json|xml|svg)$/)
  for (const path of html) {
    const content = await filesAt(out, path)
    expect(content).not.toMatch(processCopy)
    const $ = load(content)
    if (path === '404.html') continue
    expect($('link[rel="canonical"]').attr('href')).toBe(publicBase + path.replace(/index\.html$/, ''))
    $('a[href], link[href], [src]').each((_, el) => {
      if ($(el).is(external)) return
      const url = $(el).attr('href') ?? $(el).attr('src')!
      if (url.startsWith('#')) return
      expect(url).not.toMatch(/^(?:\/|\w+:)/)
      expect(url).not.toMatch(/index\.html/)
      expect(paths).toContain(targetFile(path, url))
    })
  }
})

it('合成快照的文本逐层转义，纯图条目保留全部 18 个原始下载链接', async () => {
  const text = '<script>测试</script> "\'&<>'
  const a = sample.articles[0], dir = join(temp, 'escape')
  const origin = new URL(a.originalUrl).origin
  const originalUrl = origin + '/news.shtml?id=19&v=2'
  const attachments = Array.from({ length: 18 }, (_, i) => ({ name: text + i, url: origin + '/file.pdf?id=' + i + '&v=2' }))
  const source = sample.sources.find(s => s.sourceId === a.sourceId)!
  const column = source.columns.find(c => c.columnId === a.columnId)!
  const article = { ...a, title: text, publisher: text, columnName: text, sourceName: text, sourceShortName: text,
    originalUrl, attachments }
  const rows: PublicArticle[] = [
    { ...article, id: 19, bodyStatus: 'ok', excerptParagraphs: [text] },
    { ...article, id: 18, bodyStatus: 'media_only', excerptParagraphs: [] },
  ]
  await buildSite({ ...snapshot, sources: [{ ...source, name: text, shortName: text,
    columns: [{ ...column, name: text, articleCount: 2 }] }], articles: rows }, { outDir: dir })
  for (const row of rows) {
    const html = await filesAt(dir, 'articles/' + row.id + '/index.html')
    expect(html).toContain('&lt;script&gt;测试&lt;/script&gt; &quot;&apos;&amp;&lt;&gt;')
    detail(html, row)
  }
  const xml = await filesAt(dir, 'feed.xml')
  execFileSync('xmllint', ['--nonet', '--noout', '-'], { input: xml })
  const rss = load(xml, { xmlMode: true })
  expect(rss('item > title').first().text()).toBe(text)
  const desc = load(rss('item > description').first().text())
  expect(desc('p').first().text()).toBe(text)
  expect(desc('script')).toHaveLength(0)
  expect(desc('a').last().attr('href')).toBe(attachments.at(-1)!.url)
  expect(await filesAt(dir, 'assets/search.js')).not.toContain('<script>')
  expect(await filesAt(dir, 'assets/search-data.js')).not.toContain('<script>')
})

it('空快照重建可清除旧页面及杂文件，非法输入不会覆盖上一期', async () => {
  const dir = join(temp, 'rebuild')
  await buildSite(snapshot, { outDir: dir })
  await writeFile(join(dir, 'old.pdf'), 'stale')
  const empty = { ...snapshot, sources: [], articles: [] }
  const report = await buildSite(empty, { outDir: dir })
  expect(report.counts).toMatchObject({ pages: 4, articles: 0, columns: 0, sources: 0 })
  expect(await readdir(dir)).not.toContain('old.pdf')
  await expect(readFile(join(dir, 'articles', String(snapshot.articles[0].id), 'index.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  const a = snapshot.articles[0]
  for (const change of [{ originalUrl: 'javascript:void(0)' },
    { attachments: [{ name: '表格', url: 'https://untrusted.invalid/a.pdf' }] },
    { attachments: [{ name: '表格', url: 'file:///tmp/a.pdf' }] }]) {
    await expect(buildSite({ ...snapshot, articles: [{ ...a, ...change }, ...snapshot.articles.slice(1)] },
      { outDir: dir })).rejects.toThrow(/地址|直链/)
  }
  await expect(buildSite({ ...empty, siteBaseUrl: 'data:text/plain,x' }, { outDir: dir })).rejects.toThrow('siteBaseUrl')
  const s = snapshot.sources[0]
  await expect(buildSite({ ...empty, sources: [{ ...s, columns: [{ ...s.columns[0], columnId: '..' }] }] },
    { outDir: dir })).rejects.toThrow('路由段')
  expect(JSON.parse(await filesAt(dir, 'build-manifest.json')).buildId).toBe(report.buildId)
  const alias = join(temp, 'src-alias')
  await symlink(fileURLToPath(new URL('../../src', import.meta.url)), alias)
  await expect(buildSite(empty, { outDir: join(alias, 'm3-test-not-created', 'site') })).rejects.toThrow('输出目录与工作目录冲突')
})

it('CLI 可免数据库构建，并拒绝不匹配的模式和非法页长', async () => {
  const dir = join(temp, 'cli')
  const zeroModelInput = join(temp, 'zero-model.json')
  await writeFile(zeroModelInput, JSON.stringify(sample))
  function cli(args: string[], model = 'false') {
    return spawnSync(process.execPath, ['--import', 'tsx', 'src/site/cli.ts', ...args], { encoding: 'utf8',
      env: { ...process.env, MODEL_CALLS_ENABLED: model, DATABASE_URL: 'invalid', NODE_NO_WARNINGS: '1' } })
  }
  const result = cli(['--', '--input', zeroModelInput, '--out-dir', dir, '--page-size', '10'])
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ counts: manifest.counts, modelCallsEnabled: false })
  expect(JSON.parse(result.stdout).manifestFile.sha256).toBe(createHash('sha256').update(await filesAt(dir, 'build-manifest.json')).digest('hex'))
  const rejected = cli(['--input', zeroModelInput, '--out-dir', dir], 'true')
  expect(rejected.status).not.toBe(0)
  expect(rejected.stderr).toContain('输入快照与 MODEL_CALLS_ENABLED 不一致')
  for (const value of ['0','1.5','-1']) expect(cli(['--page-size=' + value]).status).not.toBe(0)
  const savedAiInput = join(temp, 'saved-ai.json')
  await writeFile(savedAiInput, JSON.stringify(aiFixture()))
  const saved = cli(['--input', savedAiInput, '--out-dir', dir, '--include-saved-ai'])
  expect(saved.status, saved.stderr).toBe(0)
  expect(JSON.parse(saved.stdout).modelCallsEnabled).toBe(true)
  expect(await filesAt(dir, 'daily/2026-12-09/index.html')).toContain('往期日报')
}, 20_000)

function aiFixture() {
  const first = sample.articles[0]
  const second = sample.articles.find(article => article.sourceId !== first.sourceId)!
  const articles = [69, 70, 92, 92, 92, undefined, 79, 80].map((importanceScore, index): PublicArticle => {
    const record = index === 1 ? second : first
    const id = 12 - index
    return {
      ...record, id, title: `离线动态 ${id}`, publishedAt: index < 4 ? '2026-12-10' : '2026-12-09',
      originalUrl: new URL(`/offline-article-${id}.html`, record.originalUrl).href,
      excerptParagraphs: ['合成原文节选'], bodyStatus: 'ok',
      attachments: index === 0 ? [{ name: '合成附件.pdf', url: new URL('/offline.pdf', record.originalUrl).href }] : [],
      ...(importanceScore === undefined ? {} : { ai: { summary: `单独可检索的评述${id}<script>`, keyPoints: ['要点一', '要点二'],
        tags: id === 9 ? ['智能建造'] : ['质量安全'], importanceScore, importanceReason: '重要性 92 分 · 公开影响依据（评分 85/100）',
        eventTopicKey: null, provider: 'fixture', model: 'fixture', enrichedAt: '2026-12-10T02:00:00Z' } }),
    }
  })
  const sources = [first, second].map(record => {
    const source = sample.sources.find(entry => entry.sourceId === record.sourceId)!
    const column = source.columns.find(entry => entry.columnId === record.columnId)!
    return { ...source, columns: [{ ...column, articleCount: articles.filter(article => article.sourceId === record.sourceId).length }] }
  })
  const clusters = [{ id: 31, title: '跨源事件', summary: '归组摘要', tags: ['质量安全'], importanceScore: 70,
    sourceCount: 2, articleCount: 4, latestPublishedAt: '2026-12-10', members: [9, 11, 10, 12].map(articleId => ({ articleId, role: 'member' })) }]
  const topPicks = [[12, 11], [8], [8]].map((articleIds, index) => ({
    title: `日报精选 ${index + 1}`, summary: '报道摘要', articleIds, clusterIds: [] as number[],
  }))
  const overview = '部门发文集中在三个领域：一地公布标准；两地发布住房措施；三地更新监管要求。'
  const issue = { briefDate: '2026-12-10', headline: '最新一期', overview, topPicks,
    sections: [
      { title: '日报专题', summary: '其他部门发文。', articleIds: [12, 8, 5], clusterIds: [31] },
      { title: '重复专题', summary: '前文已列。', articleIds: [5, 6, 7], clusterIds: [31] },
    ], sourceArticleIds: [5, 6, 7, 8, 9, 10, 11, 12] }
  return { ...snapshot, modelCallsEnabled: true, articles, sources, clusters,
    dailyBriefs: [{ ...issue, briefDate: '2026-12-09', headline: '往期日报' }, issue] } satisfies SiteDataSnapshot
}

it('新热点按时间展示，同日先看正式通知，原文单列，旧版解读不套用到同名新稿', () => {
  const fixture = aiFixture()
  const entries = fixture.articles.slice(0, 3).map((a, i) => ({
    ...a, ai: undefined, publishedAt: i === 2 ? '2018-02-01' : '2026-04-01',
    title: ['《关于继续实施绿色建筑标识管理办法的通知》政策解读', '关于继续实施绿色建筑标识管理办法的通知', '关于印发绿色建筑标识管理办法的通知'][i],
    bodyParagraphs: [i === 1 ? '现将绿色建筑标识管理办法有效期延长五年。' : '此前发布的管理办法即将到期。'],
  }))
  const group = { ...fixture.clusters[0], title: '绿色建筑标识认定', articleCount: 3,
    members: entries.map(a => ({articleId: a.id, role: '关联发布'})), latestPublishedAt: '2026-04-01' }
  const site = { base: new URL(fixture.siteBaseUrl), sources: fixture.sources, generatedAt: fixture.generatedAt, ai: true }
  const ai = prepareAi(entries, [group], [])
  const $ = load(clustersPage(site, ai, group))
  expect($('.timeline .headline').map((_, el) => $(el).text()).get()).toEqual(entries.map(a => a.title).reverse())
  expect($('.progress').text()).toContain('有效期延长五年')
  expect($('.originals a')).toHaveLength(3)
  expect($('main').text()).not.toMatch(/阜康市|数据截至|请核对原文/)
})

it.each([
  [true, null, true],
  [true, '附件《长文件.docx》正文超出本次提取上限，请查看官网附件。', true],
  [true, '附件《长文件.docx》本次仅保留节选。附件《材料.zip》为压缩包，请查看官网附件。', true],
  [true, '附件《外部材料.docx》地址未通过信源白名单校验，请查看官网附件。', true],
  [false, '扫描件附件未能提取纯文本，请在摘要中注明见官网附件。', false],
  [false, null, true],
])('附件状态 %s / %s（存在官方附件 %s）不外露读取过程，附件入口仍在', (attachmentUsed, attachmentNotes, hasAttachments) => {
  const fixture = aiFixture(), a = fixture.articles.find(article => article.id === 11)!
  const site = { base: new URL(fixture.siteBaseUrl), sources: fixture.sources, generatedAt: fixture.generatedAt, ai: true }
  const candidate = { ...a, attachments: hasAttachments ? fixture.articles[0].attachments : [],
    ai: { ...a.ai!, attachmentUsed, attachmentNotes, keyPoints: ['因正文超出本次提取上限，完整资料请见原文。', '自2027年1月1日起施行。'] } }
  const html = detailPage(candidate, site), $ = load(html)
  expect($('.attachment-status')).toHaveLength(0)
  expect($('#attachments')).toHaveLength(hasAttachments ? 1 : 0)
  expect(html).not.toMatch(/提炼|附件解析|提取上限|节选|长文件\.docx|材料\.zip|外部材料\.docx/)
  expect($('.ai-note li').map((_, el) => $(el).text()).get()).toEqual(['自2027年1月1日起施行。'])
})

it.each([
  ['标准自2025年10月1日起实施。官网正文仅含发布公告，附件《城镇燃气标准》未能读出有效条款内容，具体内容以官网原文及附件为准。', '标准自2025年10月1日起实施。'],
  ['同步废止旧标准，相关附件未解析成功，具体以官网附件为准。', '同步废止旧标准。'],
  ['附件读取说明：官网正文仅含发布通知，附件暂无可提取纯文本。', ''],
  ['异议反馈截止12月16日；附件4未读出，具体内容以官网原文及附件为准。', '异议反馈截止12月16日。'],
  ['原有政策与本通知不一致的，以本通知为准。', '原有政策与本通知不一致的，以本通知为准。'],
  ['优化公积金提取与贷款，预算上限30万元。', '优化公积金提取与贷款，预算上限30万元。'],
  ['检测机构将验样扫码核验作为收样前置条件，报告赋码加水印。', '检测机构将验样扫码核验作为收样前置条件，报告赋码加水印。'],
  ['投标文件截止2026年12月14日09时00分，总分达到60、75、90分对应A至AAA级，满分1000分。', '投标文件截止2026年12月14日09时00分，总分达到60、75、90分对应A至AAA级，满分1000分。'],
  ['推动城市更新（重要性：85/100）。', '推动城市更新。'],
  ['附件未能读取，各区须在12月31日前报送。', '各区须在12月31日前报送。'],
  ['目前补贴标准为每户2万元，附件未能读取。', '目前补贴标准为每户2万元。'],
  ['决定暂扣该公司安全生（原文截断）。', '决定暂扣该公司安全生……。'],
  ['因附件正文超出提取上限，具体条文以官网为准。', ''],
  ['因附件格式暂无法解析，具体名单见官网附件。', ''],
  ...['申请人须在官网下载申请表，并于12月31日前提交。', '对符合条件的企业，见附件1，给予50万元奖励。',
    '补助标准为每户2万元（注：低保户另加5000元）。', '项目优先级1的申请应于9时30分前提交。',
    '评审标准为技术性70分、重要性30分。', '部分项目未取得施工许可证，责令停工。', '部分企业未提取安全生产费用，处2万元罚款。',
    '住房公积金提取上限为每户50万元。', '投标文件无法解析的，招标人应当拒收该投标文件。',
    '申请材料仅包含通知书的，不予受理。', '评审指标中，技术性：70分，重要性：30分。',
    '申请人应当在截止日前，附件未能读取。',
  ].map(text => [text, text]),
])('摘要去掉读取过程和模型自评分，不动政策内容：%s', (input, output) => {
  expect(cleanAiText(input)).toBe(output)
})

it('分享元数据按页面生成摘要，安全转义并限制长度，图片使用绝对路径', async () => {
  const data = aiFixture()
  const marker = '专项 "征求意见" & <要点>'
  const articles = data.articles.map(a => {
    if (a.id === 11) return { ...a, title: marker, ai: { ...a.ai!, summary: '重点\n' + marker + '\t' + '文'.repeat(180) } }
    if (a.id === 12) return { ...a, bodyParagraphs: [' ', '正文首段\n' + marker, '下一段'] }
    return a
  })
  const brief = { ...data.dailyBriefs[0], overview: '本期综述\n' + marker }
  const dir = join(temp, 'share-meta')
  await buildSite({ ...data, articles, dailyBriefs: [brief] }, { outDir: dir })
  const cases = [
    ['index.html', brandName, 'website', '汇聚住建部'],
    ['articles/11/index.html', marker, 'article', '重点 ' + marker],
    ['articles/12/index.html', articles[0].title, 'article', '正文首段 ' + marker],
    ['daily/index.html', '日报', 'website', '本期综述 ' + marker],
    ['daily/2026-12-09/index.html', '日报', 'website', '本期综述 ' + marker],
    ['clusters/31/index.html', data.clusters[0].title, 'website', data.clusters[0].summary],
    ['featured/index.html', 'AI 精选', 'website', '查阅值得关注'],
    ['sources/index.html', '部门信源', 'website', '按地区浏览'],
    ['about/index.html', '关于本站', 'website', '了解本站'],
    ['tags/index.html', '专题标签', 'website', '按智能建造'],
    ['search/index.html', '站内检索', 'website', '按关键词'],
  ]
  for (const [path, title, type, expected] of cases) {
    const html = await filesAt(dir, path), $ = load(html)
    const prop = (name: string) => $('meta[property="og:' + name + '"]').attr('content')
    const twitter = (name: string) => $('meta[name="twitter:' + name + '"]').attr('content')
    const description = $('meta[name="description"]').attr('content')!
    expect(description.startsWith(expected)).toBe(true)
    if (path === 'index.html') expect(description).toContain('提供 AI 精选、日报与热点归组。')
    if (path.startsWith('daily/')) {
      expect($('.issue-nav')).toHaveLength(1)
      expect($('.issue-controls a, .calendar-footer a, .issue-nav select')).toHaveLength(0)
      expect($('#daily-calendar-toggle').attr('aria-expanded')).toBe('false')
      expect($('#daily-calendar-toggle').attr('aria-controls')).toBe('daily-calendar')
      expect($('#daily-calendar[hidden]')).toHaveLength(1)
      expect($('#daily-calendar thead').text()).toBe('一二三四五六日')
      expect(JSON.parse($('#daily-calendar-data').text())).toEqual({
        current: '2026-12-09', latest: '2026-12-09',
        dates: { '2026-12-09': path === 'daily/index.html' ? '2026-12-09/' : './' },
      })
    }
    expect(html).not.toContain('住建日报')
    expect(Array.from(description).length).toBeLessThanOrEqual(140)
    expect(description).not.toMatch(/[\r\n\t]/)
    if (path === 'articles/11/index.html') {
      expect(Array.from(description)).toHaveLength(140)
      expect(description.endsWith('…')).toBe(true)
      expect(html).toContain('&quot;征求意见&quot; &amp; &lt;要点&gt;')
    }
    expect(prop('site_name')).toBe(brandName)
    expect(prop('type')).toBe(type)
    expect(prop('title')).toBe(title)
    expect(prop('description')).toBe(description)
    expect(prop('url')).toBe(publicBase + path.replace(/index\.html$/, ''))
    expect(prop('url')).toBe($('link[rel="canonical"]').attr('href'))
    expect(prop('image')).toBe(publicBase + ogCard.path)
    expect([prop('image:width'), prop('image:height')]).toEqual(['1200', '630'])
    expect([twitter('card'), twitter('title'), twitter('description'), twitter('image')])
      .toEqual(['summary_large_image', title, description, prop('image')])
  }
})

it('分享图按原字节发布，站点地图只收录规范页并使用稿件日期', async () => {
  const data = aiFixture(), dir = join(temp, 'sitemap')
  const result = await buildSite(data, { outDir: dir, pageSize: 2 })
  const built = await readFile(join(dir, ogCard.path))
  expect(built.equals(await readFile(new URL('../../src/site/' + ogCard.path, import.meta.url)))).toBe(true)
  expect([built.readUInt32BE(16), built.readUInt32BE(20)]).toEqual([1200,630])
  expect(result.files.find(file => file.path === ogCard.path)).toMatchObject({
    bytes: built.byteLength, sha256: createHash('sha256').update(built).digest('hex'),
  })
  const chunks: { type: string; data: Buffer }[] = []
  for (let p = 8; p < built.length; p += 12 + built.readUInt32BE(p)) {
    const len = built.readUInt32BE(p)
    chunks.push({ type: built.toString('ascii', p + 4, p + 8), data: built.subarray(p + 8, p + 8 + len) })
  }
  expect([...new Set(chunks.map(c => c.type))]).toEqual(['IHDR','tEXt','IDAT','IEND'])
  expect(chunks.filter(c => c.type === 'tEXt').map(c => c.data.toString('latin1'))).toEqual(['Author\0admin'])
  expect(await filesAt(dir, 'robots.txt')).toBe('User-agent: *\nAllow: /\nDisallow: /search/\nSitemap: ' + publicBase + 'sitemap.xml\n')
  const xml = await filesAt(dir, 'sitemap.xml')
  execFileSync('xmllint', ['--nonet', '--noout', '-'], { input: xml })
  const $ = load(xml, { xmlMode: true })
  expect($('urlset').attr('xmlns')).toBe('http://www.sitemaps.org/schemas/sitemap/0.9')
  const entries = new Map($('url').toArray().map(el =>
    [$(el).children('loc').text(), $(el).children('lastmod').text()] as const))
  const empty = new Set<string>()
  for (const path of result.routes.filter(path => /^tags\/[^/]+\/index\.html$/.test(path))) {
    if (!load(await filesAt(dir, path))('#static-list .row').length) empty.add(path)
  }
  expect(empty.size).toBeGreaterThan(0)
  expect([...entries.keys()]).toEqual(result.routes.filter(path => path.endsWith('.html')
    && !path.startsWith('search/') && !/(?:^|\/)page\/\d+\//.test(path))
    .filter(path => path !== '404.html' && !empty.has(path) && path !== 'daily/2026-12-10/index.html')
    .map(path => publicBase + path.replace(/index\.html$/, '')))
  for (const a of data.articles) expect(entries.get(publicBase + 'articles/' + a.id + '/')).toBe(a.publishedAt)
  expect(entries.get(publicBase + 'daily/')).toBe('2026-12-10')
  expect(entries.get(publicBase + 'daily/2026-12-09/')).toBe('2026-12-09')
  for (const date of entries.values()) expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  expect(xml).not.toMatch(/\/search\/|\/page\/|build-manifest\.json|feed\.xml/)
  expect(entries.size).toBeLessThan(50_000)
  expect(Buffer.byteLength(xml)).toBeLessThan(50 * 1024 * 1024)
})

it('关于本站从各层级页脚可达，给出反馈表；零模型时不出现 AI 说明和失效链接', async () => {
  for (const route of ['index.html', `articles/${snapshot.articles[0].id}/index.html`]) {
    const $ = load(await filesAt(out, route))
    const href = $('.footer-links a').filter((_, el) => $(el).text() === '关于本站').attr('href')!
    expect(posix.join(posix.dirname(route), href)).toBe('about/')
  }
  const $ = load(await filesAt(out, 'about/index.html'))
  expect($('.about a[href="https://f.wps.cn/g/x8aLfm2o"]').attr('rel')).toBe('noopener noreferrer')
  expect($('.about').text()).toContain(`${snapshot.sources.length} 个部门信源`)
  expect($('.about').text()).not.toContain('AI')
  const dir = join(temp, 'about-ai')
  await buildSite(aiFixture(), { outDir: dir })
  const $ai = load(await filesAt(dir, 'about/index.html'))
  expect($ai('.about h2').text()).toContain('AI 做了什么')
  expect($ai('.about a[href="../featured/"]')).toHaveLength(1)
})

it('RSS 入口在各层级打开订阅弹窗，给出完整地址并保留源文件链接', async () => {
  for (const route of ['index.html', 'sources/index.html', `articles/${snapshot.articles[0].id}/index.html`]) {
    const $ = load(await filesAt(out, route))
    const triggers = $('[data-rss-open]')
    expect(triggers).toHaveLength(2)
    triggers.each((_, el) => expect(posix.join(posix.dirname(route), $(el).attr('href')!)).toBe('feed.xml'))
    expect($('dialog#rss-dialog').attr('open')).toBeUndefined()
    expect($('#rss-dialog input[readonly]').attr('value')).toBe(publicBase + 'feed.xml')
    expect($('#rss-dialog .copy-btn').attr('data-copy-url')).toBe(publicBase + 'feed.xml')
    expect($('#rss-dialog .copy-btn').attr('data-copy-title')).toBeUndefined()
  }
})

it('公开版嵌套路由使用版本化资源且不展示赞赏入口', async () => {
  const data = aiFixture()
  const dir = join(temp, 'sponsor')
  const { files } = await buildSite(data, { outDir: dir })
  const version = createHash('sha256').update(await filesAt(dir, 'assets/style.css')).update('\0')
    .update(await filesAt(dir, 'assets/site.js')).digest('hex').slice(0, 16)
  const cases = [
    ['index.html', ''], ['articles/11/index.html', '精读'], ['articles/12/index.html', ''],
    ['daily/index.html', '日报'], ['daily/2026-12-09/index.html', '日报'],
    ['clusters/31/index.html', ''], [`sources/${data.sources[0].sourceId}/index.html`, ''],
  ]
  for (const [route, context] of cases) {
    const html = await filesAt(dir, route), $ = load(html)
    expect($('script[src*="/site.js"]').attr('src')).toMatch(new RegExp('site\\.js\\?v=' + version + '$'))
    expect($('link[href*="/style.css"]').attr('href')).toMatch(new RegExp('style\\.css\\?v=' + version + '$'))
    expect($('#sponsor-dialog, [data-sponsor-open], .sponsor-note')).toHaveLength(0)
  }
  expect(files.some(file => file.path.includes('sponsor'))).toBe(false)
})

it('日报不展示生成时间，补跑的旧期与当日期一致', async () => {
  const data = aiFixture()
  const dir = join(temp, 'daily-update-time')
  const [archive, latest] = data.dailyBriefs
  const sameDay = '2026-12-10T04:11:00.000Z'
  const nextDay = '2026-12-09T16:12:00.000Z'
  await buildSite({ ...data, dailyBriefs: [
    { ...archive, generatedAt: nextDay }, { ...latest, generatedAt: sameDay },
  ] }, { outDir: dir })

  const $home = load(await filesAt(dir, 'daily/index.html'))
  expect($home('.brief-update')).toHaveLength(0)
  const $archive = load(await filesAt(dir, 'daily/2026-12-09/index.html'))
  expect($archive('.brief-update')).toHaveLength(0)
})

it('旧快照只发布成员完整的同事件组，保留日报引用小组的原始文章', async () => {
  const data = aiFixture()
  const complete = { ...data.clusters[0], title: '2026年度江苏省建筑业新技术应用工程申报验收' }
  const smaller = { ...complete, id: 32, title: '2026年度江苏省建筑业新技术应用工程目标项目申报和验收',
    articleCount: 3, members: complete.members.slice(0, 3) }
  const other = { ...complete, id: 33, title: '另一个事件',
    members: [11, 7, 6, 5].map(articleId => ({ articleId, role: 'member' })) }
  const [oldBrief] = data.dailyBriefs
  const oldStory = { title: '当时的日报', summary: '历史来源', articleIds: [], clusterIds: [32] }
  const dir = join(temp, 'one-event')
  const built = await buildSite({ ...data, clusters: [complete, smaller, other], dailyBriefs: [
    { ...oldBrief, sourceArticleIds: smaller.members.map(m => m.articleId), topPicks: [oldStory], sections: [] },
  ] }, { outDir: dir })
  expect(built.routes).toContain('clusters/31/index.html')
  expect(built.routes).toContain('clusters/33/index.html')
  expect(await filesAt(dir, 'clusters/32/index.html')).toContain('归组已更新')
  const archive = await filesAt(dir, 'daily/2026-12-09/index.html')
  expect(archive).toContain('当时的日报')
  expect(archive).not.toContain('/articles/12/')
  expect(archive).not.toContain('clusters/32/')
  const $list = load(await filesAt(dir, 'clusters/index.html'))
  expect($list('main').text()).toContain(complete.title)
  expect($list('main').text()).not.toContain(smaller.title)
  for (const member of smaller.members) expect(archive).toContain(`/articles/${member.articleId}/"`)
})

it('兼容旧 AI 快照，提供 14 个业务领域路由、精选分数回退和来源回查', async () => {
  const data = aiFixture()
  const dir = join(temp, 'm3')
  const report = await buildSite(data, { outDir: dir, pageSize: 2 })
  const page = async (path: string) => load(await filesAt(dir, path))
  expect(report).toMatchObject({ modelCallsEnabled: true,
    ai: { enrichedArticles: 7, featuredArticles: 6, clusters: 1, dailyBriefs: 2, tags: 2 } })
  expect(manifest).not.toHaveProperty('ai')
  expect(manifest.routes.some(path => /^(daily|featured|clusters|tags)\//.test(path))).toBe(false)
  await listIds(dir, '', data.articles, 2)
  await listIds(dir, 'tags/quality-safety/', data.articles.filter(article => article.ai?.tags.includes('质量安全')), 2)
  const featured = []
  for (const path of ['featured/index.html', 'featured/page/2/index.html', 'featured/page/3/index.html']) {
    const $ = await page(path)
    featured.push(...$('#static-list .headline').map((_, el) => $(el).text()).get())
  }
  expect(featured).toEqual([11, 10, 9, 8, 6, 5].map(id => `离线动态 ${id}`))
  const $tags = await page('tags/index.html')
  const tags = $tags('.tag-grid h3 a').map((_, el) => $tags(el).attr('href')).get()
  expect(new Set(tags).size).toBe(14)
  for (const tag of tags) {
    expect(tag).toMatch(/^[a-z]+(?:-[a-z]+)*\/$/)
    expect(report.routes).toContain('tags/' + tag + 'index.html')
  }
  const $home = await page('index.html')
  const entryNames = { 'daily/index.html': '日报', 'featured/index.html': 'AI 精选',
    'clusters/index.html': '热点归组', 'tags/index.html': '专题标签' }
  for (const [path, title] of Object.entries(entryNames)) {
    const nav = $home(`.main-nav a[href="${path.replace('index.html', '')}"]`)
    expect(nav).toHaveLength(1)
    expect(nav.text()).toBe(title)
    expect((await page(path))('h1').text()).toBe(title)
  }
  expect($home('nav.intelligence, nav[aria-label="今日情报"]')).toHaveLength(0)
  expect($home('main').children().slice(0, 2).map((_, el) => $home(el).attr('class')).get()).toEqual(['page-heading', 'filter-bar'])
  expect($home('#static-list .row').first().text()).toContain('1 个附件')
  const $featured = await page('featured/page/2/index.html')
  expect($featured('.priority').last().text()).toBe('重点')
  expect($featured('.reason')).toHaveLength(0)
  expect($featured('#featured, main a[href*="clusters/"], main .tag-grid')).toHaveLength(0)
  expect($featured('.main-nav .active').text()).toBe('AI 精选')
  expect((await page('featured/page/3/index.html'))('.priority')).toHaveLength(1)
  const $detail = await page('articles/9/index.html')
  expect($detail('.ai-note').next().is('.detail-actions')).toBe(true)
  expect($detail('.ai-note li').map((_, el) => $detail(el).text()).get()).toEqual(['要点一', '要点二'])
  expect($detail('.related-events .event-link').attr('href')).toBe('../../clusters/31/')
  expect($detail('.related-events h2').text()).toBe('相关热点')
  expect($detail('.related-events .references > li')).toHaveLength(3)
  expect($detail('.ai-note script')).toHaveLength(0)
  detail(await filesAt(dir, 'articles/12/index.html'), data.articles[0])
  const $withoutAi = await page('articles/12/index.html')
  expect($withoutAi('.ai-note')).toHaveLength(0)
  const $daily = await page('daily/index.html')
  expect($daily('main').text()).not.toMatch(/覆盖|涉及|无补录/)
  expect($daily('.overview-lead').text()).toBe('部门发文集中在三个领域')
  expect($daily('.overview-points li').map((_, el) => $daily(el).text()).get())
    .toEqual(['一地公布标准', '两地发布住房措施', '三地更新监管要求。'])
  expect($daily('.source-coverage a').map((_, el) => $daily(el).text()).get())
    .toEqual([data.sources[0].shortName + ' 7', data.sources[1].shortName + ' 1'])
  expect($daily('.daily-reading h2').map((_, el) => $daily(el).text()).get()).toEqual(['速览', '值得关注', '其余动态'])
  expect($daily('.daily-grid, .issue-archive, .issue-references')).toHaveLength(0)
  expect($daily('.pick-list > li')).toHaveLength(2)
  expect($daily('.pick-list h3 a').text()).toBe('日报精选 2')
  expect($daily('.pick-list h3 a').attr('href')).toBe('../articles/8/')
  expect($daily('.pick-list > li').last().text()).not.toContain('离线动态 8')
  expect($daily('.pick-list .priority').text()).toBe('重点')
  expect($daily('.brief-group h3').map((_, el) => $daily(el).text()).get()).toEqual(['质量安全 3 篇', '其他动态 2 篇'])
  expect($daily('.brief-group').first().find('.brief-ref-title').map((_, el) => $daily(el).text()).get())
    .toEqual([5, 10, 6].map(id => '离线动态 ' + id))
  expect($daily('.brief-group').last().find('.brief-ref-title').map((_, el) => $daily(el).text()).get())
    .toEqual([9, 7].map(id => '离线动态 ' + id))
  expect($daily('.brief-group').text()).not.toMatch(/日报专题|重复专题|其他部门发文|前文已列/)
  expect($daily('.group-summary, .more-refs')).toHaveLength(0)
  expect(await filesAt(dir, 'assets/style.css')).toMatch(/\.more-refs\[open\]\s*>\s*summary\s*\{\s*display:\s*none\s*;?\s*\}/)
  expect($daily('.article-section a[href="../clusters/31/"]')).toHaveLength(1)
  expect($daily('.issue-controls a').text()).toBe('← 上一期')
  expect($daily('.issue-controls a').attr('href')).toBe('2026-12-09/')
  expect($daily('#daily-calendar-toggle time').text()).toBe('2026-12-10')
  expect(JSON.parse($daily('#daily-calendar-data').text())).toEqual({
    current: '2026-12-10', latest: '2026-12-10',
    dates: { '2026-12-10': '2026-12-10/', '2026-12-09': '2026-12-09/' },
  })
  const $older = await page('daily/2026-12-09/index.html')
  expect($older('.issue-controls a').text()).toBe('下一期 →')
  expect($older('.issue-controls a').attr('href')).toBe('../2026-12-10/')
  expect($older('.calendar-footer a').text()).toBe('最新一期')
  expect($older('.calendar-footer a').attr('href')).toBe('../2026-12-10/')
  const olderCalendar = JSON.parse($older('#daily-calendar-data').text())
  expect(olderCalendar).toEqual({ current: '2026-12-09', latest: '2026-12-10',
    dates: { '2026-12-10': '../2026-12-10/', '2026-12-09': './' } })
  for (const [date, href] of Object.entries(olderCalendar.dates)) {
    expect(new URL(String(href), 'file:///site/daily/2026-12-09/').pathname).toBe('/site/daily/' + date + '/')
  }
  expect($tags('.directory-group h2').map((_, el) => $tags(el).text()).get()).toEqual(['核心重点赛道', '通用住建领域'])
  for (const path of ['daily/index.html', 'daily/2026-12-10/index.html']) {
    const $ = await page(path)
    expect($('h1').text()).toBe('日报')
    const ids = []
    for (const anchor of $('.pick-list h3 a, .brief-ref-title').toArray()) {
      const href = $(anchor).attr('href')!
      const id = Number(href.match(/articles\/(\d+)\//)![1])
      ids.push(id)
      const article = data.articles.find(a => a.id === id)!
      const row = $(anchor).closest('li')
      expect(row.text()).toContain(article.sourceShortName)
      expect(row.find('time').attr('datetime')).toBe(article.publishedAt)
      expect(row.find('a[target="_blank"]').attr('href')).toBe(article.originalUrl)
      expect(row.find('a[target="_blank"]').attr('rel')).toBe('noopener noreferrer')
      const $guide = await page(targetFile(path, href))
      expect($guide('h1').text()).toBe(article.title)
      expect($guide('.detail-actions a.primary').attr('href')).toBe(article.originalUrl)
      expect($guide('.crumb a').eq(1).text()).toBe(article.sourceShortName)
    }
    expect(ids.sort((a, b) => a - b)).toEqual(data.dailyBriefs[1].sourceArticleIds)
  }
  for (const [path, count] of [['clusters/index.html', 3], ['clusters/31/index.html', 4]] as const) {
    const $ = await page(path)
    const sources = $('.references > li, .event-refs > li')
    expect(sources).toHaveLength(count)
    expect(sources.first().find('a').first().text()).toBe('离线动态 12')
    sources.each((_, el) => {
      const [local, official] = $(el).find('a').toArray()
      const articleId = Number($(local).attr('href')!.match(/articles\/(\d+)\//)![1])
      const article = data.articles.find(entry => entry.id === articleId)!
      expect($(official).attr('href')).toBe(article.originalUrl)
      expect($(official).attr('rel')).toBe('noopener noreferrer')
      expect($(el).find('time').attr('datetime')).toBe(article.publishedAt)
      expect($(el).text()).toContain(article.sourceShortName)
    })
  }
  const files = new Set(report.files.map(file => file.path))
  for (const path of report.routes.filter(path => path.endsWith('.html'))) {
    const html = await filesAt(dir, path)
    expect(html).not.toMatch(processCopy)
    const $ = load(html)
    if (path === '404.html') continue
    const internal = $('a[href], link[href], [src], [action]').not(external)
    for (const el of internal) {
      const url = $(el).attr('href') ?? $(el).attr('src') ?? $(el).attr('action')!
      if (url.startsWith('#')) continue
      expect(url).not.toMatch(/^(?:\/|\w+:)/)
      expect(files.has(targetFile(path, url)), path + ' → ' + url).toBe(true)
    }
    expect($('.main-nav a')).toHaveLength(6)
  }
  const $sources = await page('sources/index.html')
  expect($sources('h1').text()).toBe('部门信源')
  expect($sources('.directory-card a')).toHaveLength(data.sources.length)
  const { sourceId } = data.articles[0]
  const $source = await page(`sources/${sourceId}/index.html`)
  expect($source('.column-links, #source')).toHaveLength(0)
  expect($source('#search-results').attr('data-scope-source')).toBe(sourceId)
  const $tag = await page('tags/quality-safety/index.html')
  expect($tag('#tag [selected]').attr('value')).toBe('质量安全')
  expect($tag('#search-results').attr('data-scope-tag')).toBe('质量安全')
  const rows = JSON.parse(await filesAt(dir, 'search-index.json'))
  const searchJs = await filesAt(dir, 'assets/search.js')
  const searchDataJs = await filesAt(dir, 'assets/search-data.js')
  const search = runInNewContext(searchJs + '\nprepareSearch(rows)', { rows })
  expect(searchDataJs).not.toContain('<script>')
  expect(rows.map((row: { id: number }) => row.id)).toEqual(data.articles.map(article => article.id))
  expect(rows[3]).toMatchObject({ aiSummary: '单独可检索的评述9<script>', domainTags: ['智能建造'], tier: 'L2', hasAiSummary: true, isPriority: true })
  expect(rows[3]).not.toHaveProperty('importanceReason')
  expect(rows[3]).not.toHaveProperty('importanceScore')
  expect(rows[5]).toMatchObject({ domainTags: [], tier: null, hasAiSummary: false, isPriority: false })
  expect(search(['评述9<script>'], {}, { tag: '智能建造', featured: true })).toEqual([rows[3]])
  expect(search(['评述9<script>'], {}, { tag: '质量安全' })).toEqual([])
  expect(search([], { tag: '质量安全' }, { source: rows[1].sourceId })).toEqual([rows[1]])
  expect(search([], { att: true, featured: true }, {})).toEqual([])
  expect(search([], { att: true }, {})).toEqual([rows[0]])
  expect(search([], {}, { featured: true }).map((row: { id: number }) => row.id)).toEqual([11, 10, 9, 8, 6, 5])
  expect(searchJs).not.toContain('<script>')
  expect((await page('search/index.html'))('#tag option')).toHaveLength(15)
  const rebuilt = await buildSite(snapshot, { outDir: dir })
  expect(rebuilt).not.toHaveProperty('ai')
  expect(await readdir(dir)).not.toContain('daily')
  expect((await page('search/index.html'))('#tag, #featured')).toHaveLength(0)
  expect((await page('index.html'))('.intelligence, .priority, a.tag')).toHaveLength(0)
})

it('月历周一开头，计算当前期、有日报、无日报及闰月空位', async () => {
  const script = await readFile(new URL('../../src/site/site.js', import.meta.url), 'utf8')
  const code = script.slice(script.indexOf('function calendarDays('), script.indexOf('const calendarToggle'))
  const calendarDays = runInNewContext(code + '\ncalendarDays')
  const data = { current: '2024-02-14', dates: { '2024-02-14': 'index.html', '2024-02-29': '../2024-02-29/index.html' } }
  const days = calendarDays(new Date('2024-02-01T00:00:00Z'), data)
  expect(days.slice(0, 3)).toEqual([null, null, null])
  expect(days[3]).toEqual({ day: 1, date: '2024-02-01', href: undefined, current: false })
  expect(days[16]).toEqual({ day: 14, date: '2024-02-14', href: 'index.html', current: true })
  expect(days[31]).toEqual({ day: 29, date: '2024-02-29', href: '../2024-02-29/index.html', current: false })
  expect(days.slice(32)).toEqual([null, null, null])
  expect(calendarDays(new Date('2024-03-01T00:00:00Z'), data).some((day: { href?: string } | null) => day?.href)).toBe(false)
})

it('单期日报显示月历并隐藏空分组，兼容短速览、跨年覆盖和遗漏文章兜底', () => {
  const data = aiFixture()
  const [a, b] = data.articles
  const idle = sample.sources.find(source => !data.sources.some(s => s.sourceId === source.sourceId))!
  const site = { ...data, sources: [...data.sources, idle], base: new URL(data.siteBaseUrl), ai: true }
  const brief = { ...data.dailyBriefs[1], sourceArticleIds: [a.id], sections: [], overview: '今日发布一则通知。',
    topPicks: [{ title: '通知', summary: '发布通知。', articleIds: [a.id], clusterIds: [] }] }
  const render = () => load(dailyPage(site, prepareAi(data.articles, data.clusters, [brief])))
  const $ = render()
  expect($('.issue-controls a, .issue-archive, .overview-points, .brief-group')).toHaveLength(0)
  expect($('#daily-calendar-toggle')).toHaveLength(1)
  expect($('.daily-overview > p').text()).toBe('今日发布一则通知。')
  expect($('main').text()).not.toMatch(/覆盖|涉及|无入选/)
  expect($('.daily-reading h2').map((_, el) => $(el).text()).get()).toEqual(['速览', '值得关注'])

  brief.briefDate = '2027-01-01'
  b.publishedAt = '2027-01-01'
  brief.sourceArticleIds.push(b.id)
  const $legacy = render()
  expect($legacy('.brief-group h3').text()).toBe('其他动态 1 篇')
  expect($legacy('.brief-group .brief-ref-title').attr('href')).toBe(`../articles/${b.id}/`)
})

it.each([[4, 4, 0], [5, 3, 2]])('无重叠的 %i 篇分组保留原文案并按篇数折叠', (count, visible, folded) => {
  const data = aiFixture()
  const site = { ...data, base: new URL(data.siteBaseUrl), ai: true }
  const pick = data.dailyBriefs[1].topPicks[1]
  const articleIds = data.articles.filter(a => !pick.articleIds.includes(a.id)).slice(0, count).map(a => a.id)
  const brief = { ...data.dailyBriefs[1], topPicks: [pick], sourceArticleIds: [...pick.articleIds, ...articleIds],
    sections: [{ title: '住建发文', summary: '各部门发布新的住建文件。', articleIds, clusterIds: [] }] }
  const $ = load(dailyPage(site, prepareAi(data.articles, data.clusters, [brief])))
  expect($('.brief-group h3').text()).toBe('住建发文 ' + count + ' 篇')
  expect($('.group-summary').text()).toBe('各部门发布新的住建文件。')
  expect($('.brief-group > .brief-refs li')).toHaveLength(visible)
  expect($('.more-refs li')).toHaveLength(folded)
  expect($('.more-refs summary').text()).toBe(folded ? '展开其余 ' + folded + ' 篇 ▾' : '')
  expect($('.more-refs[open]')).toHaveLength(0)
})

it('拒绝坏路由、无效 AI 数据和非公开引用，保留上次有效构建', async () => {
  const dir = join(temp, 'm3-invalid')
  const data = aiFixture()
  const input = join(temp, 'm3.json')
  await writeFile(input, JSON.stringify(data))
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/site/cli.ts', '--input', input, '--out-dir', dir],
    { encoding: 'utf8', env: { ...process.env, MODEL_CALLS_ENABLED: 'true', DATABASE_URL: 'invalid', NODE_NO_WARNINGS: '1' } })
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({ modelCallsEnabled: true })
  const manifestBefore = await filesAt(dir, 'build-manifest.json')
  const scenarios: [string, (copy: typeof data) => void][] = [
    ['日报字段', copy => { copy.dailyBriefs[0].briefDate = '../index' }],
    ['日报字段', copy => { copy.dailyBriefs[0].briefDate = '2026-02-30' }],
    ['日报字段', copy => { Object.assign(copy.dailyBriefs[0], { generatedAt: '2026-12-10T00:12:00' }) }],
    ['事件归组字段', copy => { copy.clusters[0].id = -1 }],
    ['归组成员引用', copy => { copy.clusters[0].members[0].articleId = 500 }],
    ['日报来源引用', copy => { copy.dailyBriefs[0].sourceArticleIds.push(500) }],
    ['日报条目引用', copy => { copy.dailyBriefs[0].topPicks[0].clusterIds.push(500) }],
    ['文章 AI 字段', copy => { copy.articles[0].ai!.tags = ['../index'] }],
    ['文章 AI 字段', copy => { copy.articles[0].ai!.importanceScore = 101 }],
    ['静态路由段', copy => { copy.sources[0].columns[0].columnId = '%2e%2e' }],
  ]
  for (const [message, change] of scenarios) {
    const invalid = structuredClone(data)
    change(invalid)
    await expect(buildSite(invalid, { outDir: dir })).rejects.toThrow(message)
  }
  await expect(buildSite({ ...snapshot, modelCallsEnabled: false, sources: data.sources, articles: data.articles }, { outDir: dir }))
    .rejects.toThrow('零模型快照含有 AI 字段')
  expect(await filesAt(dir, 'build-manifest.json')).toBe(manifestBefore)
}, 20_000)

it('无日报时主导航保留模块入口，全空刊物保留开启标记并通过发布端离线核验', async () => {
  const dir = join(temp, 'm3-empty')
  const { dailyBriefs, clusters, ...data } = aiFixture()
  const page = async (path: string) => load(await filesAt(dir, path))
  await buildSite(data, { outDir: dir })
  const $withoutBrief = await page('index.html')
  expect($withoutBrief('nav.intelligence')).toHaveLength(0)
  expect($withoutBrief('.main-nav a').map((_, el) => $withoutBrief(el).text()).get())
    .toEqual(['全部动态', '日报', 'AI 精选', '热点归组', '专题标签', '部门信源'])
  const articles = data.articles.map(({ ai, ...article }) => article)
  const report = await buildSite({ ...data, articles }, { outDir: dir })
  expect(report).toMatchObject({ modelCallsEnabled: true,
    ai: { enrichedArticles: 0, featuredArticles: 0, clusters: 0, dailyBriefs: 0, tags: 0 } })
  expect(report.routes.some(path => /^(daily|featured|clusters|tags)\//.test(path))).toBe(false)
  const source = data.sources[0]
  for (const path of ['index.html', 'search/index.html', `sources/${source.sourceId}/index.html`, 'articles/12/index.html']) {
    const $ = await page(path)
    expect($('.main-nav a').map((_, el) => $(el).text()).get()).toEqual(['全部动态', '部门信源'])
    expect($('.intelligence, .ai-note, #tag, #featured')).toHaveLength(0)
  }
  const rows = JSON.parse(await filesAt(dir, 'search-index.json'))
  expect(rows).toHaveLength(articles.length)
  expect(rows[0]).toMatchObject({ domainTags: [], tier: null, hasAiSummary: false, isPriority: false })
  const verified = await verifyRemoteDeployment('https://offline-fixture.pages.dev/', report, async input => {
    const path = new URL(String(input)).pathname
    return siteResponse(path, await filesAt(dir, path === '/' ? 'index.html' : path))
  })
  expect(verified).toMatchObject({ modelCallsEnabled: true, verified: true })
})

it('允许项目内 var/builds/<stage>/site 临时构建目录，仍拒绝 var 及其他受保护路径与符号链接逃逸', async () => {
  const empty = { ...snapshot, sources: [], articles: [] }
  const projectRoot = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '')
  const buildsRoot = join(projectRoot, 'var', 'builds')
  await mkdir(buildsRoot, { recursive: true })
  const stageWork = await mkdtemp(join(buildsRoot, 'test-stage-'))
  const lazyWork = join(buildsRoot, 'test-verify-' + randomUUID())
  const linkWork = join(buildsRoot, 'test-link-' + randomUUID())
  const outwardLink = join(buildsRoot, 'test-link-' + randomUUID())
  try {
    const stageOut = join(stageWork, 'site')
    const staged = await buildSite(empty, { outDir: stageOut })
    expect(JSON.parse(await filesAt(stageOut, 'build-manifest.json')).buildId).toBe(staged.buildId)

    const lazyOut = join(lazyWork, 'site')
    const lazy = await buildSite(empty, { outDir: lazyOut })
    expect(JSON.parse(await filesAt(lazyOut, 'build-manifest.json')).buildId).toBe(lazy.buildId)

    await symlink(join(projectRoot, 'var', 'scheduler'), linkWork)
    await symlink(temp, outwardLink)
    const previewAlias = join(temp, 'alias-to-var')
    await symlink(join(projectRoot, 'var'), previewAlias)
    for (const blocked of [
      join(projectRoot, 'var'),
      join(projectRoot, 'var', 'builds'),
      join(projectRoot, 'var', 'builds', 'direct-child'),
      join(projectRoot, 'var', 'builds', '.hidden', 'site'),
      join(projectRoot, 'var', 'builds', 'test-stage', 'previous'),
      join(projectRoot, 'var', 'builds', 'test-stage', 'site', 'nested'),
      join(projectRoot, 'var', 'scheduler'),
      join(projectRoot, 'var', 'scheduler', 'site'),
      join(projectRoot, 'var', 'receipts'),
      join(projectRoot, 'var', 'launchd'),
      join(projectRoot, 'var', 'preview'),
      join(projectRoot, 'var', 'preview-m4', 'nested'),
      join(projectRoot, 'var', 'preview-m4-backup'),
      join(projectRoot, 'var', 'prod-init'),
      join(linkWork, 'site'),
      join(outwardLink, 'site'),
      join(previewAlias, 'preview-m4'),
      join(previewAlias, 'builds', posix.basename(outwardLink), 'site'),
    ]) {
      await expect(buildSite(empty, { outDir: blocked })).rejects.toThrow('输出目录与工作目录冲突')
    }
  } finally {
    await rm(stageWork, { recursive: true, force: true })
    await rm(lazyWork, { recursive: true, force: true })
    await rm(linkWork, { recursive: true, force: true })
    await rm(outwardLink, { recursive: true, force: true })
  }
})

it('build 保留有实质正文或已用附件的 L2 精读，无实质正文且附件不可读时仅隐藏 ai 且保留 L2', async () => {
  const dir = join(temp, 'keep-l2-reading')
  const base = classified.articles.find(a => a.decision?.tier === 'L2' && a.ai)!
  const source = classified.sources.find(s => s.sourceId === base.sourceId)!
  const col = source.columns.find(c => c.columnId === base.columnId)!
  const keptByBody: PublicArticle = {
    ...base, id: 901, publishedAt: '2026-12-18', title: '有实质正文且附无法提取文本PDF的通知',
    originalUrl: new URL('/901.html', base.originalUrl).href,
    bodyParagraphs: ['第一段明确适用范围和目标要求，说明建设工程质量检测资料的整理、归档和核对规则。', '第二段明确组织实施和监督要求，规定责任单位应按年度计划完成检查并报送进展情况。'.repeat(2)],
    attachments: [{ name: '规划原件.pdf', url: new URL('/901.pdf', base.originalUrl).href }],
    ai: { ...base.ai!, attachmentUsed: false, attachmentNotes: '附件《规划原件.pdf》为扫描件，暂无可提取文本。' },
  }
  const keptByAttachment: PublicArticle = {
    ...base, id: 902, publishedAt: '2026-12-18', title: '主附件已读但含压缩包的通知',
    originalUrl: new URL('/902.html', base.originalUrl).href,
    bodyParagraphs: ['本文主要内容以官网附件形式发布。'],
    attachments: [{ name: '导则.docx', url: new URL('/902.docx', base.originalUrl).href }, { name: '附录.zip', url: new URL('/902.zip', base.originalUrl).href }],
    ai: { ...base.ai!, attachmentUsed: true, attachmentNotes: '附件《附录.zip》为压缩包，请查看官网附件。' },
  }
  const hiddenAiKeepL2: PublicArticle = {
    ...base, id: 903, publishedAt: '2026-12-18', title: '关于印发〈郑州市智能建造发展规划（2026-2030年）〉的通知',
    originalUrl: new URL('/903.html', base.originalUrl).href,
    bodyParagraphs: ['本文主要内容以官网附件形式发布。'],
    attachments: [{ name: '发展规划原件.pdf', url: new URL('/903.pdf', base.originalUrl).href }],
    ai: { ...base.ai!, attachmentUsed: false, attachmentNotes: '扫描件附件暂无可提取文本' },
  }
  const data: SiteDataSnapshot = {
    ...classified,
    sources: [{ ...source, columns: [{ ...col, articleCount: 3 }] }],
    articles: [hiddenAiKeepL2, keptByAttachment, keptByBody],
  }
  await buildSite(data, { outDir: dir, briefDay: '2026-12-18' })
  const $901 = load(await filesAt(dir, 'articles/901/index.html'))
  expect($901('.ai-note .ai-summary').text()).toBe(base.ai!.summary)
  const $902 = load(await filesAt(dir, 'articles/902/index.html'))
  expect($902('.ai-note .ai-summary').text()).toBe(base.ai!.summary)
  const $903 = load(await filesAt(dir, 'articles/903/index.html'))
  expect($903('.ai-note')).toHaveLength(0)
  expect($903('.attachment-status')).toHaveLength(0)
  expect($903('.attachments a').attr('href')).toBe(hiddenAiKeepL2.attachments[0].url)
  const $featured = load(await filesAt(dir, 'featured/index.html'))
  expect($featured('#static-list .headline').map((_, el) => $featured(el).attr('href')).get()).toEqual([
    '../articles/903/', '../articles/902/', '../articles/901/',
  ])
  expect($featured('#priority-only')).toHaveLength(1)
  expect($featured('#priority-only').closest('label').text()).toBe('仅看重点')
  const $daily = load(await filesAt(dir, 'daily/2026-12-18/index.html'))
  expect($daily('[data-article="903"] .digest-badge').text()).toBe('扫描件附件')
})

it('search-data.js 索引非 personal 附件名并保持 L0/L1/L2 2-bit 无损往返，featured 支持仅看重点筛选', async () => {
  const dir = join(temp, 'search-att-tier')
  const base = classified.articles.find(a => a.decision?.tier === 'L2')!
  const source = classified.sources.find(s => s.sourceId === base.sourceId)!
  const col = source.columns.find(c => c.columnId === base.columnId)!
  const aL2: PublicArticle = {
    ...base, id: 954, publishedAt: '2026-12-18', title: '智能建造专项政策',
    originalUrl: new URL('/954.html', base.originalUrl).href,
    attachments: [{ name: '智能建造实施指南<script>.pdf', url: new URL('/guide.pdf', base.originalUrl).href }],
    decision: { ...base.decision!, tier: 'L2', importanceScore: 85 },
  }
  const aL1: PublicArticle = {
    ...base, id: 953, publishedAt: '2026-12-18', title: '常规业务通知',
    originalUrl: new URL('/953.html', base.originalUrl).href,
    attachments: [{ name: '业务备案表.docx', url: new URL('/form.docx', base.originalUrl).href }],
    decision: { ...base.decision!, tier: 'L1', importanceScore: 55 },
    ai: undefined,
  }
  const aL0: PublicArticle = {
    ...base, id: 952, publishedAt: '2026-12-18', title: '常规发证公告',
    originalUrl: new URL('/952.html', base.originalUrl).href,
    attachments: [],
    decision: { ...base.decision!, tier: 'L0', importanceScore: 20 },
    ai: undefined,
  }
  const aPersonal: PublicArticle = {
    ...base, id: 951, publishedAt: '2026-12-18', title: '拟聘人员名单公示',
    originalUrl: new URL('/951.html', base.originalUrl).href,
    attachments: [{ name: '张三个人信息名单.xlsx', url: new URL('/p.xlsx', base.originalUrl).href }],
    decision: undefined,
    ai: undefined,
  }
  const data: SiteDataSnapshot = {
    ...classified,
    sources: [{ ...source, columns: [{ ...col, articleCount: 4 }] }],
    articles: [aL2, aL1, aL0, aPersonal],
  }
  await buildSite(data, { outDir: dir, briefDay: '2026-12-18' })
  const rows = JSON.parse(await filesAt(dir, 'search-index.json'))
  const searchJs = await filesAt(dir, 'assets/search.js')
  const searchDataJs = await filesAt(dir, 'assets/search-data.js')
  expect(searchDataJs).not.toContain('<script>')
  const payload = JSON.parse(searchDataJs.slice('window.__bsSearchLoad('.length, searchDataJs.lastIndexOf(')')))
  const unpacked = runInNewContext(searchJs + '\nunpackSearchData(payload)', { payload })
  expect(unpacked).toEqual(rows)
  expect(unpacked.map((r: { id: number; tier: string | null }) => [r.id, r.tier])).toEqual([
    [954, 'L2'], [953, 'L1'], [952, 'L0'], [951, null],
  ])
  expect(unpacked.find((r: { id: number }) => r.id === 954).attachmentNames).toEqual(['智能建造实施指南<script>.pdf'])
  expect(unpacked.find((r: { id: number }) => r.id === 951)).not.toHaveProperty('attachmentNames')
  const search = runInNewContext(searchJs + '\nprepareSearch(rows)', { rows: unpacked })
  expect(search(['实施指南<script>'], {}, {}).map((r: { id: number }) => r.id)).toEqual([954])
  expect(search(['业务备案表'], {}, {}).map((r: { id: number }) => r.id)).toEqual([953])
  expect(search(['张三个人信息'], {}, {})).toEqual([])
  expect(search([], { priority: true }, { featured: true }).map((r: { id: number }) => r.id)).toEqual([954])
  expect(unpacked.find((r: { id: number }) => r.id === 954)).not.toHaveProperty('importanceScore')
})

it('build 保持受限类严格排除出 clusters/dailyBriefs，允许非受限纯图解 L2，且不再对外生成补录页面或冗余日报板块', async () => {
  const dir = join(temp, 'image-and-clean-daily')
  const first = classified.articles.find(a => a.decision?.tier === 'L2')!
  const second = classified.articles.find(a => a.sourceId !== first.sourceId)!
  const imagePolicy: PublicArticle = {
    ...first, id: 961, publishedAt: '2026-12-16', firstSeenDay: '2026-12-16',
    title: '一图读懂超长期特别国债支持老旧电梯更新政策',
    originalUrl: new URL('/961.html', first.originalUrl).href,
    bodyStatus: 'media_only', bodyParagraphs: [], excerptParagraphs: [], attachments: [],
    decision: { ...first.decision!, docType: '政策法规', tier: 'L2' },
    ai: undefined,
  }
  const secondNormal: PublicArticle = {
    ...second, id: 962, publishedAt: '2026-12-16', firstSeenDay: '2026-12-17',
    title: '关于推进老旧电梯更新工作的通知',
    originalUrl: new URL('/962.html', second.originalUrl).href,
    bodyStatus: 'ok', bodyParagraphs: ['明确老旧电梯更新补贴对象与办理流程。', '各地应建立台账并加强质量安全监管。'],
    attachments: [],
    decision: { ...first.decision!, docType: '政策法规', tier: 'L2' },
    ai: undefined,
  }
  const restrictedList: PublicArticle = {
    ...first, id: 963, publishedAt: '2026-12-16', firstSeenDay: '2026-12-16',
    title: '图解绿色建筑示范项目验收名单公示',
    originalUrl: new URL('/963.html', first.originalUrl).href,
    bodyStatus: 'media_only', bodyParagraphs: [], excerptParagraphs: [], attachments: [],
    decision: { ...first.decision!, tier: 'L2' },
    ai: undefined,
  }
  const earlySupplement: PublicArticle = {
    ...first, id: 960, publishedAt: '2026-12-10', firstSeenDay: '2026-12-16',
    title: '关于印发《绿色建筑实施意见》的通知',
    originalUrl: new URL('/960.html', first.originalUrl).href,
    bodyStatus: 'ok', bodyParagraphs: ['本文主要内容以官网附件形式发布。'],
    attachments: [{ name: '实施意见.pdf', url: new URL('/960.pdf', first.originalUrl).href }],
    decision: { ...first.decision!, docType: '政策法规', tier: 'L2', tierReason: '核心赛道直通（扫描件附件·未精读）' },
    ai: undefined,
  }
  const orphanSupplement: PublicArticle = {
    ...first, id: 959, publishedAt: '2026-12-09', firstSeenDay: '2026-12-17',
    title: '关于印发《城市更新行动方案》的通知',
    originalUrl: new URL('/959.html', first.originalUrl).href,
    bodyStatus: 'ok', bodyParagraphs: ['明确重点任务和阶段目标，提出年度实施安排、责任分工和监督检查要求。'.repeat(3)],
    attachments: [],
    decision: { ...first.decision!, docType: '政策法规', tier: 'L2' },
    ai: undefined,
  }
  const s1 = classified.sources.find(s => s.sourceId === first.sourceId)!
  const s2 = classified.sources.find(s => s.sourceId === second.sourceId)!
  const data: SiteDataSnapshot = {
    ...classified,
    sources: [
      { ...s1, columns: [{ ...s1.columns[0], articleCount: 4 }] },
      { ...s2, columns: [{ ...s2.columns[0], articleCount: 1 }] },
    ],
    articles: [restrictedList, secondNormal, imagePolicy, earlySupplement, orphanSupplement],
    clusters: [
      {
        id: 71, title: '老旧电梯更新政策与落地', summary: '跨源政策与图解。', tags: ['城市更新'], importanceScore: 80,
        sourceCount: 2, articleCount: 2, latestPublishedAt: '2026-12-16',
        members: [{ articleId: 961, role: '图解' }, { articleId: 962, role: '通知' }],
      },
      {
        id: 72, title: '含受限图解的归组', summary: '应被排除。', tags: ['绿色建筑'], importanceScore: 70,
        sourceCount: 2, articleCount: 2, latestPublishedAt: '2026-12-16',
        members: [{ articleId: 963, role: '受限' }, { articleId: 962, role: '通知' }],
      },
    ],
  }
  const built = await buildSite(data, { outDir: dir, briefDay: '2026-12-17' })
  expect(built.routes).not.toContain('clusters/71/index.html')
  expect(built.routes).not.toContain('clusters/72/index.html')
  expect(built.routes.some(route => route.includes('/supplements/'))).toBe(false)
  expect(built.routes).toContain('articles/959/index.html')
  expect(built.routes).toContain('articles/960/index.html')
  for (const route of ['daily/index.html', 'daily/2026-12-16/index.html']) {
    const html = await filesAt(dir, route)
    const $page = load(html)
    expect(html, route).not.toMatch(/补录|本期主线|跨源联动|补录批次/)
    expect($page('.pick-points, .pick-meta, .pick-att, .pick-hot, .issue-lead, .digest-linkage, .digest-supplements, .linkage-item')).toHaveLength(0)
    expect($page('[data-article="962"] .digest-badge')).toHaveLength(0)
    expect($page('.digest-illustrated [data-article="961"] .digest-badge').text()).toBe('图解')
    expect($page('.digest-illustrated [data-article="963"]')).toHaveLength(0)
    const calData = JSON.parse($page('#daily-calendar-data').text())
    expect(calData.supplements).toBeUndefined()
  }
  const css = await filesAt(dir, 'assets/style.css')
  expect(css).not.toMatch(/\.(?:pick-points|pick-meta|pick-att|pick-hot|issue-lead|digest-linkage|digest-supplements|linkage-item|calendar-badge)\b/)
})

it('列表按日期分组、使用 SVG 附件图标且无过程性文案，详情具备目录、复制与同信源上下篇', async () => {
  const dir = join(temp, 'ui-upgrade')
  const base = classified.articles.find(a => a.bodyStatus === 'ok')!
  const source = classified.sources.find(s => s.sourceId === base.sourceId)!
  const col = source.columns.find(c => c.columnId === base.columnId)!
  const longDoc: PublicArticle = {
    ...base, id: 981, publishedAt: '2026-12-22', title: '关于深化智能建造试点的长文通知',
    originalUrl: new URL('/981.html', base.originalUrl).href,
    attachments: [{ name: '实施细则.pdf', url: new URL('/981.pdf', base.originalUrl).href }],
    bodyBlocks: [
      { type: 'heading', level: 2, text: '一、总体要求' },
      { type: 'paragraph', role: 'body', text: '明确建设目标与工作原则。' },
      { type: 'heading', level: 2, text: '二、重点任务' },
      { type: 'paragraph', role: 'body', text: '推动全过程数字化协同。' },
      { type: 'heading', level: 3, text: '（一）标准体系' },
      { type: 'paragraph', role: 'body', text: '完善配套技术导则。' },
      { type: 'heading', level: 2, text: '三、保障措施' },
      { type: 'paragraph', role: 'body', text: '强化组织领导与经费支持。' },
    ],
  }
  const rosterDoc: PublicArticle = {
    ...base, id: 980, publishedAt: '2026-12-21', title: '关于公布2026年注册建造师注册人员名单的公告',
    originalUrl: new URL('/980.html', base.originalUrl).href,
    attachments: [], bodyBlocks: undefined, decision: undefined, ai: undefined,
  }
  const olderDoc: PublicArticle = {
    ...base, id: 979, publishedAt: '2025-12-30', title: '关于开展年度质量安全检查的通知',
    originalUrl: new URL('/979.html', base.originalUrl).href,
    attachments: [], bodyBlocks: [{ type: 'heading', level: 2, text: '一、检查范围' }, { type: 'paragraph', role: 'body', text: '覆盖在建房屋市政工程。' }],
    decision: undefined, ai: undefined,
  }
  await buildSite({
    ...classified,
    sources: [{ ...source, columns: [{ ...col, articleCount: 3 }] }],
    articles: [longDoc, rosterDoc, olderDoc],
  }, { outDir: dir, briefDay: '2026-12-22' })

  const $home = load(await filesAt(dir, 'index.html'))
  expect($home('#static-list .date-group').map((_, el) => $home(el).attr('data-date')).get())
    .toEqual(['2026-12-22', '2026-12-21', '2025-12-30'])
  expect($home('#static-list .date-heading').map((_, el) => $home(el).text()).get())
    .toEqual(['12月22日周二', '12月21日周一', '2025年12月30日周二'])
  expect($home('#static-list .row').first().find('.row-meta time.sr-only').attr('datetime')).toBe('2026-12-22')
  expect($home('#static-list .row').first().find('svg.ico-att')).toHaveLength(1)
  expect($home('#static-list').html()).not.toContain('📎')
  expect($home('#static-list').text()).not.toMatch(/仅按官网公开标题分类|不进行 AI 精读/)
  expect($home('#filter-toggle')).toHaveLength(1)
  expect($home('#active-filters[hidden]')).toHaveLength(1)
  expect($home('#back-to-top[hidden]')).toHaveLength(1)

  const $long = load(await filesAt(dir, 'articles/981/index.html'))
  expect($long('.detail.has-toc')).toHaveLength(1)
  expect($long('.detail-toc .toc-list a').map((_, el) => [$long(el).attr('href'), $long(el).text()]).get())
    .toEqual(['#sec-1', '一、总体要求', '#sec-2', '二、重点任务', '#sec-3', '（一）标准体系', '#sec-4', '三、保障措施'])
  expect($long('#sec-1').text()).toBe('一、总体要求')
  expect($long('.copy-wrap[hidden] .copy-btn').attr('data-copy-title')).toBe(longDoc.title)
  expect($long('.source-pager .pager-prev').attr('href')).toBe('../980/')
  expect($long('.source-pager .pager-next')).toHaveLength(0)

  const $roster = load(await filesAt(dir, 'articles/980/index.html'))
  expect($roster('.detail-toc')).toHaveLength(0)
  expect($roster('.article-body')).toHaveLength(0)
  expect($roster('.detail-actions a').first().attr('href')).toBe(rosterDoc.originalUrl)
  expect($roster('.source-pager .pager-next').attr('href')).toBe('../981/')
  expect($roster('.source-pager .pager-prev').attr('href')).toBe('../979/')

  const $older = load(await filesAt(dir, 'articles/979/index.html'))
  expect($older('.detail-toc')).toHaveLength(0)

  const css = await filesAt(dir, 'assets/style.css')
  expect(css).toContain('prefers-color-scheme:dark')
  // 系统暗色与手动暗色必须是同一套颜色。
  expect(css.split('--bg-canvas:#151618')).toHaveLength(3)
  expect(css).toContain('prefers-reduced-motion:reduce')
  expect(css).toContain('@media print')
  expect(css).toContain('.headline:visited')

  const siteJs = await filesAt(dir, 'assets/site.js')
  const bjCode = siteJs.slice(siteJs.indexOf('function beijingDates('), siteJs.indexOf('function labelDateGroups('))
  const beijingDates = runInNewContext(bjCode + '\nbeijingDates')
  expect(beijingDates(new Date('2026-12-22T16:30:00Z'))).toEqual({ today: '2026-12-23', yesterday: '2026-12-22' })

  const searchJs = await filesAt(dir, 'assets/search.js')
  expect(searchJs).not.toContain('📎')
  // 检索结果由脚本渲染，日期结构须与静态列表一致。
  type Node = { tag: string; cls: string; dateTime?: string; kids: (Node | string)[]; append: (...kids: (Node | string)[]) => void }
  const node = (tag: string, cls = '', text = ''): Node => ({ tag, cls, kids: text ? [text] : [], append(...kids) { this.kids.push(...kids) } })
  const html = (n: Node | string): string => typeof n === 'string' ? n
    : `<${n.tag}${n.cls ? ` class="${n.cls}"` : ''}${n.dateTime ? ` datetime="${n.dateTime}"` : ''}>${n.kids.map(html).join('')}</${n.tag}>`
  const clientMark = runInNewContext(searchJs + '\ndateMark')
  for (const date of ['2026-12-22', '2025-12-30']) expect(html(clientMark(date, 2026, node))).toBe(dateMark(date, 2026))
})

it('同一输入与业务日期连续构建两次，历史页面与资源哈希完全一致，只有首页、最新日报、RSS 与清单带构建时间', async () => {
  const data = aiFixture()
  const [left, right] = [join(temp, 'stable-a'), join(temp, 'stable-b')]
  const first = await buildSite(data, { outDir: left, briefDay: '2026-12-10' })
  await new Promise(resolve => setTimeout(resolve, 5))
  const second = await buildSite(data, { outDir: right, briefDay: '2026-12-10' })
  expect(first.generatedAt).not.toBe(second.generatedAt)
  const volatile = new Set(['index.html', 'daily/index.html', 'feed.xml', 'featured/feed.xml', 'daily/feed.xml'])
  const hashes = (report: typeof first) => new Map(report.files.map(file => [file.path, file.sha256]))
  const [a, b] = [hashes(first), hashes(second)]
  expect([...a.keys()].sort()).toEqual([...b.keys()].sort())
  for (const [path, sha] of a) if (!volatile.has(path)) expect(b.get(path), path).toBe(sha)
  for (const path of first.routes.filter(path => path.endsWith('.html'))) {
    const html = await filesAt(left, path)
    expect(html.includes('更新于'), path).toBe(volatile.has(path))
  }
})

it('三档 RSS 合法并带 self 链接、分类与精读要点，订阅弹窗列出全部频道，_headers 覆盖品牌与分享图', async () => {
  const data = aiFixture(), dir = join(temp, 'feeds')
  const built = await buildSite(data, { outDir: dir, briefDay: '2026-12-10' })
  const feeds = [['feed.xml', brandName], ['featured/feed.xml', brandName + ' · AI 精选'], ['daily/feed.xml', brandName + ' · 每日日报']]
  for (const [path, title] of feeds) {
    expect(built.routes).toContain(path)
    const xml = await filesAt(dir, path)
    execFileSync('xmllint', ['--nonet', '--noout', '-'], { input: xml })
    const $ = load(xml, { xmlMode: true })
    expect($('channel > title').text()).toBe(title)
    expect($('channel > link').text()).toBe(publicBase)
    expect($('channel > atom\\:link').attr('href')).toBe(publicBase + path)
    expect($('channel > atom\\:link').attr('rel')).toBe('self')
  }
  const featured = load(await filesAt(dir, 'featured/feed.xml'), { xmlMode: true })
  expect(featured('item > link').map((_, el) => featured(el).text()).get()).toEqual([11, 10, 9, 8, 6, 5].map(id => publicBase + `articles/${id}/`))
  const item = featured('item').first()
  expect(item.children('category').map((_, el) => featured(el).text()).get()).toEqual([data.articles[1].sourceShortName, '质量安全'])
  const desc = load(item.children('description').text())
  expect(desc('p').first().text()).toBe('单独可检索的评述11<script>')
  expect(desc('script')).toHaveLength(0)
  expect(desc('li').map((_, el) => desc(el).text()).get()).toEqual(['要点一', '要点二'])
  const daily = load(await filesAt(dir, 'daily/feed.xml'), { xmlMode: true })
  expect(daily('item > link').map((_, el) => daily(el).text()).get()).toEqual(['2026-12-10', '2026-12-09'].map(d => publicBase + `daily/${d}/`))
  const $home = load(await filesAt(dir, 'index.html'))
  expect($home('#rss-dialog input[readonly]').map((_, el) => $home(el).attr('value')).get()).toEqual(feeds.map(([path]) => publicBase + path))
  expect($home('#rss-dialog .copy-btn')).toHaveLength(3)
  expect($home('link[rel="alternate"][type="application/rss+xml"]')).toHaveLength(3)
  const site = JSON.parse($home('script[type="application/ld+json"]').text())
  expect(site).toMatchObject({ '@type': 'WebSite', url: publicBase, potentialAction: { target: publicBase + 'search/?q={search_term_string}' } })
  const headers = await filesAt(dir, '_headers')
  for (const path of ['favicon.svg', 'assets/logo.svg', 'assets/og-card.png']) {
    expect(headers).toContain(`/${path}\n  Cache-Control: public, max-age=86400, stale-while-revalidate=604800\n`)
  }
  const $article = load(await filesAt(dir, 'articles/12/index.html'))
  expect($article('meta[name="description"]').attr('content')).toBe(`${data.articles[0].sourceName} 2026-12-10 发布：离线动态 12`)
})

it('搜索包形态标识改为标志位：n 为空、ni 恒为 -1，扫描件与真实图解互不混淆，页面不再出现过程性说明', async () => {
  const dir = join(temp, 'flags')
  const first = classified.articles.find(a => a.decision?.tier === 'L2')!
  const source = classified.sources.find(s => s.sourceId === first.sourceId)!
  const base = { ...first, ai: undefined, attachments: [] as PublicArticle['attachments'] }
  const rows: PublicArticle[] = [
    { ...base, id: 973, publishedAt: '2026-12-16', title: '一图读懂超长期特别国债支持老旧电梯更新政策', originalUrl: new URL('/973.html', first.originalUrl).href,
      bodyStatus: 'media_only', bodyParagraphs: [], excerptParagraphs: [], decision: { ...first.decision!, docType: '政策法规', tier: 'L2' } },
    { ...base, id: 972, publishedAt: '2026-12-16', title: '图解绿色建筑示范项目验收名单公示', originalUrl: new URL('/972.html', first.originalUrl).href,
      bodyStatus: 'media_only', bodyParagraphs: [], excerptParagraphs: [], decision: { ...first.decision!, tier: 'L2' } },
    { ...base, id: 971, publishedAt: '2026-12-16', title: '关于印发《绿色建筑实施意见》的通知', originalUrl: new URL('/971.html', first.originalUrl).href,
      bodyStatus: 'ok', bodyParagraphs: ['本文主要内容以官网附件形式发布。'],
      attachments: [{ name: '实施意见.pdf', url: new URL('/971.pdf', first.originalUrl).href }],
      decision: { ...first.decision!, docType: '政策法规', tier: 'L2', tierReason: '核心赛道直通（扫描件附件·未精读）' } },
  ]
  await buildSite({ ...classified, sources: [{ ...source, columns: [{ ...source.columns[0], articleCount: 3 }] }], articles: rows },
    { outDir: dir, briefDay: '2026-12-16' })
  const searchJs = await filesAt(dir, 'assets/search.js')
  const searchDataJs = await filesAt(dir, 'assets/search-data.js')
  const payload = JSON.parse(searchDataJs.slice('window.__bsSearchLoad('.length, searchDataJs.lastIndexOf(')')))
  expect(Object.keys(payload)).toEqual(['v', 's', 'p', 't', 'dt', 'ds', 'o', 'n', 'l', 'r'])
  expect(payload.n).toEqual([])
  for (const tuple of payload.r) if (tuple.length > 14) expect(tuple[14]).toBe(-1)
  const flags = new Map<number, number>(payload.r.map((tuple: unknown[]) => [tuple[0] as number, tuple[5] as number]))
  expect([973, 972, 971].map(id => [flags.get(id)! & 1, flags.get(id)! & 32, flags.get(id)! & 64])).toEqual([[1, 0, 64], [1, 0, 0], [0, 32, 0]])
  expect(searchDataJs + await filesAt(dir, 'search-index.json')).not.toMatch(/未精读|不进行 AI 精读|仅依据官网公开|请查阅官网原文/)
  const indexRows = JSON.parse(await filesAt(dir, 'search-index.json'))
  expect(runInNewContext(searchJs + '\nunpackSearchData(payload)', { payload })).toEqual(indexRows)
  const $home = load(await filesAt(dir, 'index.html'))
  const flagText = (id: number) => $home(`#static-list a.headline[href="articles/${id}/"]`).closest('.row').find('.row-flag:not(.has-att)').map((_, el) => $home(el).text()).get()
  expect([973, 972, 971].map(flagText)).toEqual([['图解'], ['图片正文'], ['扫描件附件']])
})

it('RSS 过滤分段手机号、全角数字与国际化邮箱，归组日期按北京时间对齐且打印隐藏日历', async () => {
  const data = aiFixture()
  const badSummary = '详情请咨询 138 0000 0000 或发送邮件至 demo@示例.测试。'
  const badPoint = '复核咨询：１３９-１２３４-５６７８'
  const articles = data.articles.map(a => a.id === 11
    ? { ...a, ai: { ...a.ai!, summary: '明确智能建造核心目标与适用范围。', keyPoints: ['【核心目标】推进示范应用。', badPoint] } }
    : a.id === 10
      ? { ...a, ai: { ...a.ai!, summary: badSummary, keyPoints: ['【执行节点】按期推进。', '邮箱：demo@示例.测试'] } }
      : a)
  const briefs = data.dailyBriefs.map(b => ({
    ...b,
    topPicks: b.topPicks.map((p, i) => i === 0 ? { ...p, summary: badSummary } : p),
  }))
  const dir = join(temp, 'rss-contact-and-tz')
  await buildSite({ ...data, articles, dailyBriefs: briefs }, { outDir: dir, briefDay: '2026-12-10' })
  for (const feedPath of ['feed.xml', 'featured/feed.xml', 'daily/feed.xml']) {
    const xml = await filesAt(dir, feedPath)
    expect(xml).not.toMatch(/138 0000 0000|139-1234-5678|１３９|demo@示例\.测试/)
  }
  const featured = load(await filesAt(dir, 'featured/feed.xml'), { xmlMode: true })
  const item11Desc = load(featured('item').first().children('description').text())
  expect(item11Desc('li').map((_, el) => item11Desc(el).text()).get()).toEqual(['【核心目标】推进示范应用。'])
  const css = await filesAt(dir, 'assets/style.css')
  expect(css.slice(css.indexOf('@media print'))).toContain('.daily-calendar')

  // 年终工作的例行引用不构成条例的后续进展。
  const first = classified.articles.find(a => a.decision?.tier === 'L2')!
  const second = classified.articles.find(a => a.sourceId !== first.sourceId)!
  const s1 = classified.sources.find(s => s.sourceId === first.sourceId)!
  const s2 = classified.sources.find(s => s.sourceId === second.sourceId)!
  const oldLaw: PublicArticle = {
    ...first, id: 1101, publishedAt: '2025-12-20', title: '关于印发《某市建筑市场管理条例》的通知',
    originalUrl: new URL('/1101.html', first.originalUrl).href,
    bodyParagraphs: ['全文规定建筑市场监管职责与基本制度。'.repeat(5)], attachments: [], ai: undefined,
  }
  const recentCite: PublicArticle = {
    ...second, id: 1102, publishedAt: '2026-12-19', title: '关于贯彻《某市建筑市场管理条例》做好年终工作的通知',
    originalUrl: new URL('/1102.html', second.originalUrl).href,
    bodyParagraphs: ['对照《某市建筑市场管理条例》开展日常工作。'.repeat(5)], attachments: [], ai: undefined,
  }
  const tzDir = join(temp, 'tz-cluster')
  const tzBuilt = await buildSite({
    ...classified,
    generatedAt: '2026-12-20T20:00:00.000Z',
    sources: [
      { ...s1, columns: [{ ...s1.columns[0], articleCount: 1 }] },
      { ...s2, columns: [{ ...s2.columns[0], articleCount: 1 }] },
    ],
    articles: [recentCite, oldLaw],
    clusters: [],
    dailyBriefs: [],
  }, { outDir: tzDir })
  expect(tzBuilt.ai?.clusters).toBe(0)
})

it('B05 收口：历史日报、RSS 原文摘录与未吸收旧归组角色均过滤敏感联系方式与非白名单角色', async () => {
  const data = aiFixture()
  const articles = data.articles.map(a => a.id === 12
    ? { ...a, excerptParagraphs: ['常规正文摘录内容。', '如遇疑问请发邮件至 demo@示例.测试 或致电 138 0000 0000 咨询。'] }
    : a)
  const clusters = data.clusters.map(c => ({
    ...c,
    members: c.members.map((m, i) => ({ ...m, role: i === 0 ? '张三' : '中央原发' })),
  }))
  const dailyBriefs = data.dailyBriefs.map(b => ({
    ...b,
    headline: '今日动态（咨询 138 0000 0000）',
    overview: '综合综述：联系 demo@示例.测试 核对。',
    topPicks: b.topPicks.map((p, i) => i === 0
      ? { ...p, title: '重点条目 138 0000 0000', summary: '详情请发 demo@示例.测试' } : p),
    sections: b.sections.map((s, i) => i === 0
      ? { ...s, title: '专题联系 138 0000 0000', summary: '反馈至 demo@示例.测试' } : s),
  }))
  const dir = join(temp, 'b05-artifacts')
  await buildSite({ ...data, articles, clusters, dailyBriefs }, { outDir: dir, briefDay: '2026-12-10' })
  for (const path of ['daily/index.html', 'daily/2026-12-09/index.html', 'feed.xml', 'featured/feed.xml', 'daily/feed.xml']) {
    const content = await filesAt(dir, path)
    expect(content, path).not.toMatch(/138 0000 0000|demo@示例\.测试/)
  }
  // 合法非敏感摘录仍在主 RSS 中保留。
  expect(await filesAt(dir, 'feed.xml')).toContain('常规正文摘录内容。')
  const clusterHtml = await filesAt(dir, 'clusters/31/index.html')
  expect(clusterHtml).not.toContain('张三')
  const $cluster = load(clusterHtml)
  const roles = $cluster('.event-role').map((_, el) => $cluster(el).text()).get()
  expect(roles).toContain('关联发布')
  expect(roles).not.toContain('中央原发')
  expect(roles).not.toContain('张三')
})

it('B05 第三轮收口：归组标题含分段手机号或国际化邮箱时，全站所有构建文本文件零泄露且合法归组保留', async () => {
  for (const [tag, injected] of [['mobile', '138 0000 0000'], ['email', 'demo@示例.测试']] as const) {
    const data = aiFixture()
    // 同时覆盖历史归档日报（2026-12-10）与新版重建日报（2026-12-20）以及热点归组页与详情页关联事件。
    const extra1: PublicArticle = {
      ...data.articles[0], id: 21, publishedAt: '2026-12-20', title: '关于印发《绿色建筑专项行动方案》的通知',
      originalUrl: new URL('/offline-article-21.html', data.articles[0].originalUrl).href,
      bodyParagraphs: ['明确2027年绿色建筑建设目标、质量验收规范、试点支持措施和责任分工要求。'.repeat(3)],
      ai: { ...data.articles[1].ai!, summary: '明确绿色建筑专项行动目标与推进步骤。', importanceScore: 88 },
    }
    const extra2: PublicArticle = {
      ...data.articles[1], id: 20, publishedAt: '2026-12-20', title: '关于推进绿色建筑专项行动的通知',
      originalUrl: new URL('/offline-article-20.html', data.articles[1].originalUrl).href,
      bodyParagraphs: ['同步细化绿色建筑项目申报、评估和监督管理要求，确保按期完成任务。'.repeat(3)],
      ai: { ...data.articles[1].ai!, summary: '细化绿色建筑专项行动落实措施。', importanceScore: 84 },
    }
    const articles = [extra1, extra2, ...data.articles]
    const sources = data.sources.map(s => ({
      ...s,
      columns: s.columns.map(c => ({ ...c, articleCount: articles.filter(a => a.sourceId === s.sourceId && a.columnId === c.columnId).length })),
    }))
    const clusters = [
      { ...data.clusters[0], title: `跨源事件 ${injected}`, members: data.clusters[0].members.map(m => ({ ...m, role: '中央原发' })) },
      { id: 32, title: `绿色建筑联动 ${injected}`, summary: `综述 ${injected}`, tags: ['绿色建筑'], importanceScore: 85,
        sourceCount: 2, articleCount: 2, latestPublishedAt: '2026-12-20',
        members: [{ articleId: 21, role: '中央原发' }, { articleId: 20, role: '地方落实' }] },
      { id: 33, title: '正常跨源专题', summary: '正常归组综述。', tags: ['质量安全'], importanceScore: 76,
        sourceCount: 2, articleCount: 2, latestPublishedAt: '2026-12-20',
        members: [{ articleId: 21, role: '中央原发' }, { articleId: 20, role: '地方落实' }] },
    ]
    const dir = join(temp, `b05-cluster-title-${tag}`)
    const report = await buildSite({ ...data, sources, articles, clusters }, { outDir: dir, briefDay: '2026-12-20' })
    const textFiles = report.files.map(f => f.path).filter(p => /\.(?:html|xml|json|js|css|txt)$/.test(p))
    const leaked: string[] = []
    for (const path of textFiles) {
      const content = await filesAt(dir, path)
      if (content.includes(injected)) leaked.push(path)
    }
    expect(leaked, injected).toEqual([])
    // 验证新版日报保持原版清爽（无跨源联动/本期主线/补录/pickExtra），且热点归组页与详情页保留合法归组标题与角色。
    for (const route of ['daily/index.html', 'daily/2026-12-20/index.html']) {
      const dailyHtml = await filesAt(dir, route)
      const $daily = load(dailyHtml)
      expect(dailyHtml, route).not.toMatch(/补录|本期主线|跨源联动|补录批次/)
      expect($daily('.pick-points, .pick-meta, .pick-att, .pick-hot, .issue-lead, .digest-linkage, .digest-supplements, .linkage-item')).toHaveLength(0)
    }
    const validClusterHtml = await filesAt(dir, 'clusters/33/index.html')
    expect(validClusterHtml).toContain('正常跨源专题')
    expect(validClusterHtml).not.toContain('中央原发')
    expect(validClusterHtml).toContain('政策发布')
    expect(validClusterHtml).toContain('地方落实')
    expect(await filesAt(dir, 'articles/21/index.html')).toContain('正常跨源专题')
  }
})

it('热点入口有事项目录和文件查找，文章回链到主题，保留原归组地址', async () => {
  const data = aiFixture()
  data.articles[0].title = '智能建造试点申报通知</script><script>unsafe'
  data.articles[1].title = '智能建造项目评价工作'
  const dir = join(temp,'topic-directory')
  await buildSite(data,{outDir:dir})
  const html = await filesAt(dir,'clusters/index.html')
  const $ = load(html)
  expect($('h1').text()).toBe('热点归组')
  expect($('#topic-reader nav[aria-label="热点目录"]')).toHaveLength(1)
  expect($('#file-groups a[href="31/"]').length).toBeGreaterThan(0)
  expect(html).not.toContain('</script><script>unsafe')
  const detail = load(await filesAt(dir,'articles/12/index.html'))
  expect(detail('.related-events a[href="../../clusters/#22"]').text()).toContain('智能建造试点')
  expect(await filesAt(dir,'clusters/31/index.html')).toContain('热点归组')
})
