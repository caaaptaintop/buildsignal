import {editions,firstEdition,hasSubstantiveBody,isIllustrated,isScannedUnreadable} from './daily.js'
import {beijingDay} from '../ai/types.js'
import {applyLimit,titleClassification,titleSupplement} from '../shared/reading-policy.js'
import {distinct,sameDocuments} from './same-document.js'
import {scannedAttachmentOnly,unavailable} from '../shared/attachment-policy.js'
import {verifiedEdition} from '../db/editions.js'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { articleTiers, coreTracks, docStages, docTypes, domainTags,
  type PublicArticle, type PublicArticleDecision, type PublicBriefStory, type PublicEventCluster,
  type SiteDataSnapshot } from '../contracts/index.js'
import { validateAttachment } from '../shared/attachments.js'
import { isBodyBlocks } from '../shared/body-blocks.js'
import { normalizeArticleTags } from '../shared/article-tags.js'
import { linkEvents } from './event-links.js'
import { isAllowedUrl } from '../shared/url.js'
import { sources as whitelist } from '../sources/whitelist.js'
import { articleDomainTags, cleanAiText, isFeatured, isPriority, prepareAi, redactContacts, tagSlugs } from './ai.js'
import { topicDirectory } from './topic-directory.js'
import { clustersPage, dailyPage, tagsPage } from './ai-pages.js'
import { aboutPath, layout, link, absolute, chinaTime, clusterPath, dailyPath, detailPath, escape, listPath, notFoundPage, sourcesPath, type SiteShell } from './layout.js'
import { articleSummary, dailyRss, detailPage, listPage, rss, aboutPage, sourcesPage } from './pages.js'
import { styles } from './styles.js'
import { brandAssets, brandName, faviconPath, logoPath, ogCard } from './brand.js'
import { sponsorAssets } from './sponsor.js'
import { maskContacts } from '../ai/client.js'

import { localProvider, withLocalNotes, type LocalNote } from './offline-review.js'

import { localLabel, withLocalSources, type LocalSource } from './local-sources.js'
interface Options { briefDay?:string; outDir?: string; pageSize?: number; offline?: { notes: LocalNote[]; expected: string; sources?: { rows: LocalSource[]; expected: string } } }
interface FileEntry { path: string; bytes: number; sha256: string }

function fileEntry(path: string, data: string | Buffer): FileEntry {
  return { path, bytes: Buffer.byteLength(data), sha256: createHash('sha256').update(data).digest('hex') }
}

function segment(value: string) {
  if (typeof value !== 'string' || !value || /[^a-zA-Z0-9_-]/.test(value)) {
    throw new Error('无效的静态路由段')
  }
}

const isDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value
}
const isTimestamp = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value))
const isText = (value: unknown) => typeof value === 'string' && !!value.trim()
const isId = (value: number) => Number.isSafeInteger(value) && value > 0
const isScore = (value: number) => Number.isInteger(value) && value >= 0 && value <= 100
const unique = (value: unknown[]): boolean => new Set(value).size === value.length
const paragraphs = (value: unknown) => Array.isArray(value) && value.every(part => typeof part === 'string')
// 旧快照仍含历史标签，展示时只取契约中的业务领域。
const validTags = (value: unknown) => Array.isArray(value)
  && value.every(tag => typeof tag === 'string' && /^[\p{L}\p{N}]+$/u.test(tag)) && unique(value)

function validateDecision(decision: PublicArticleDecision) {
  if (!decision || !docTypes.includes(decision.docType) || !docStages.includes(decision.docStage)
    || !articleTiers.includes(decision.tier) || !Array.isArray(decision.coreTracks)
    || !decision.coreTracks.every(track => coreTracks.includes(track)) || !unique(decision.coreTracks)
    || !validTags(decision.domainTags) || !isScore(decision.importanceScore) || !isText(decision.tierReason)
    || typeof decision.lowConfidence !== 'boolean' || !isText(decision.provider) || !isText(decision.model)
    || !isTimestamp(decision.decidedAt)) throw new Error('文章分类决策字段无效')
}

function validateAi(snapshot: SiteDataSnapshot, articles: Map<number, PublicArticle>) {
  const { clusters: clusterRows = [], dailyBriefs = [] } = snapshot
  if (!Array.isArray(clusterRows) || !Array.isArray(dailyBriefs)) throw new Error('AI 快照归组或日报列表无效')
  const clusters = new Map<number, PublicEventCluster>()
  for (const cluster of clusterRows) {
    if (!cluster || !isId(cluster.id) || clusters.has(cluster.id) || !isText(cluster.title) || !isText(cluster.summary)
      || !validTags(cluster.tags) || !isScore(cluster.importanceScore) || !isDate(cluster.latestPublishedAt)
      || !Array.isArray(cluster.members) || cluster.members.length < 2) throw new Error('事件归组字段无效或重复')
    const members = new Map<number, PublicArticle>()
    for (const member of cluster.members) {
      const article = member && articles.get(member.articleId)
      if (!article || members.has(article.id) || !isText(member.role)) throw new Error('事件归组成员引用无效或重复')
      members.set(article.id, article)
    }
    const sources = new Set([...members.values()].map(article => article.sourceId))
    if (sources.size < 2 || sources.size !== cluster.sourceCount || members.size !== cluster.articleCount) {
      throw new Error('事件归组计数不一致')
    }
    clusters.set(cluster.id, cluster)
  }
  const dates = new Set<string>()
  for (const brief of dailyBriefs) {
    if (!brief || !isDate(brief.briefDate) || dates.has(brief.briefDate) || !isText(brief.headline) || !isText(brief.overview)
      || (brief.generatedAt !== undefined && (!isTimestamp(brief.generatedAt) || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(brief.generatedAt)))
      || !Array.isArray(brief.topPicks) || !Array.isArray(brief.sections)) throw new Error('日报字段无效或重复')
    if (!Array.isArray(brief.sourceArticleIds) || !unique(brief.sourceArticleIds)
      || !brief.sourceArticleIds.every(id => articles.has(id))) throw new Error('日报来源引用无效或重复')
    const sources = new Set(brief.sourceArticleIds)
    const used = new Set<number>()
    for (const story of [...brief.topPicks, ...brief.sections] as PublicBriefStory[]) {
      if (!story || !isText(story.title) || !isText(story.summary)
        || !Array.isArray(story.articleIds) || !unique(story.articleIds) || !story.articleIds.every(id => sources.has(id))
        || !Array.isArray(story.clusterIds) || !unique(story.clusterIds) || !story.clusterIds.every(id => clusters.has(id))
        || !(story.articleIds.length || story.clusterIds.length)) throw new Error('日报条目引用无效或重复')
      for (const id of story.articleIds) used.add(id)
      for (const id of story.clusterIds) {
        for (const member of clusters.get(id)!.members) {
          if (!sources.has(member.articleId)) throw new Error('日报归组成员缺少来源引用')
          used.add(member.articleId)
        }
      }
    }
    if (!sources.size || used.size !== sources.size) throw new Error('日报来源与条目引用不一致')
    dates.add(brief.briefDate)
  }
}

type Moved = Map<number, number | undefined>
function groupEvents(snapshot: SiteDataSnapshot, today: string): [SiteDataSnapshot, Moved] {
  if (!snapshot.clusters) return [snapshot, new Map()]
  const { clusters, moved } = linkEvents(snapshot.articles, snapshot.clusters, today)
  const current = new Map(clusters.map(group => [group.id, new Set(group.members.map(m => m.articleId))]))
  // 往期日报只列当期文章，归组后来有增减的改为直接列出当时的成员。
  const changed = new Map(snapshot.clusters.filter(group => current.get(group.id)?.size !== group.articleCount
    || group.members.some(m => !current.get(group.id)?.has(m.articleId)))
    .map(group => [group.id, group.members.map(member => member.articleId)]))
  const fixedRefs = (story: PublicBriefStory) => ({
    ...story,
    articleIds: [...new Set([...story.articleIds, ...story.clusterIds.flatMap(id => changed.get(id) ?? [])])],
    clusterIds: story.clusterIds.filter(id => !changed.has(id)),
  })
  return [{ ...snapshot, clusters, dailyBriefs: snapshot.dailyBriefs?.map(brief => ({ ...brief,
    topPicks: brief.topPicks.map(fixedRefs), sections: brief.sections.map(fixedRefs) })) }, moved]
}

function validate(snapshot: SiteDataSnapshot) {
  if (!snapshot || snapshot.schemaVersion !== 1 || typeof snapshot.modelCallsEnabled !== 'boolean'
    || !Array.isArray(snapshot.sources) || !Array.isArray(snapshot.articles)) throw new Error('快照版本或字段无效')
  const base = typeof snapshot.siteBaseUrl === 'string' ? URL.parse(snapshot.siteBaseUrl) : null
  if (!base || !/^https?:$/.test(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('siteBaseUrl 须为 HTTP(S) 站点地址')
  }
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  if (!isTimestamp(snapshot.generatedAt)) throw new Error('快照时间无效')
  const sourceIds = new Set<string>()
  const counts = new Map<string, number>()
  for (const s of snapshot.sources) {
    if (!s || !isText(s.name) || !isText(s.shortName) || !Array.isArray(s.columns)) throw new Error('快照主体字段无效')
    segment(s.sourceId)
    if (!whitelist.some(source => source.sourceId === s.sourceId) || sourceIds.has(s.sourceId)) throw new Error('快照主体未知或重复')
    sourceIds.add(s.sourceId)
    for (const c of s.columns) {
      if (!c || !isText(c.name) || !Number.isSafeInteger(c.articleCount) || c.articleCount < 0) throw new Error('快照栏目字段无效')
      segment(c.columnId)
      const key = s.sourceId + '/' + c.columnId
      if (counts.has(key)) throw new Error('快照栏目重复')
      counts.set(key, 0)
    }
  }
  const articles = new Map<number, PublicArticle>()
  let previous: PublicArticle | undefined
  for (const a of snapshot.articles) {
    if (!a || !isId(a.id) || articles.has(a.id)) throw new Error('文章 ID 无效或重复')
    articles.set(a.id, a)
    if (!isDate(a.publishedAt) || !isTimestamp(a.collectedAt)) throw new Error('文章日期无效')
    if (a.bodyBlocks !== undefined && !isBodyBlocks(a.bodyBlocks)) throw new Error('文章结构化正文无效')
    if (![a.sourceName, a.sourceShortName, a.columnName, a.title, a.publisher].every(value => typeof value === 'string')
      || !paragraphs(a.excerptParagraphs) || (a.bodyParagraphs !== undefined && !paragraphs(a.bodyParagraphs))) {
      throw new Error('文章正文或元数据无效')
    }
    if (previous && (previous.publishedAt < a.publishedAt || (previous.publishedAt === a.publishedAt && previous.id <= a.id))) {
      throw new Error('快照未按 publishedAt DESC, id DESC 排序')
    }
    previous = a
    segment(a.sourceId)
    segment(a.columnId)
    const key = a.sourceId + '/' + a.columnId
    const count = counts.get(key)
    if (count === undefined) throw new Error('文章引用未知栏目')
    counts.set(key, count + 1)
    const source = whitelist.find(s => s.sourceId === a.sourceId)
    if (!source || typeof a.originalUrl !== 'string' || !isAllowedUrl(a.originalUrl, source.allowedHosts)) throw new Error('官网原文地址无效')
    if (!Array.isArray(a.attachments) || a.attachments.some(f => !f || !isText(f.name) || typeof f.url !== 'string'
      || validateAttachment(f, source.allowedAttachmentHosts))) {
      throw new Error('官网附件直链无效')
    }
    if (a.bodyStatus !== 'ok' && a.bodyStatus !== 'media_only') throw new Error('文章正文状态无效')
    if (!snapshot.modelCallsEnabled && (a.decision !== undefined || a.ai !== undefined)) throw new Error('零模型快照含有 AI 字段')
    if(a.officialClassification&&(a.ai||a.decision||(!verifiedEdition(a)&&!((a.readingLimit||titleSupplement(a.title))&&JSON.stringify(a.officialClassification)===JSON.stringify(titleClassification(a.title))))||!docTypes.includes(a.officialClassification.docType)||!a.officialClassification.domainTags.every(t=>domainTags.includes(t))))throw Error('classification_gate')
    if (a.decision !== undefined) validateDecision(a.decision)
    if (a.ai !== undefined) {
      const data = a.ai
      if (!data || !isText(data.summary) || !isText(data.importanceReason) || !isScore(data.importanceScore)
        || !(data.eventTopicKey === null || isText(data.eventTopicKey)) || !isText(data.provider)
        || !isText(data.model) || !isTimestamp(data.enrichedAt)
        || (data.attachmentUsed !== undefined && typeof data.attachmentUsed !== 'boolean')
        || (data.attachmentNotes != null && typeof data.attachmentNotes !== 'string')
        || !validTags(data.tags) || !Array.isArray(data.keyPoints) || data.keyPoints.length < 2
        || data.keyPoints.length > 5 || !data.keyPoints.every(isText)) {
        throw new Error('文章 AI 字段无效')
      }
    }
  }
  for (const s of snapshot.sources) {
    for (const c of s.columns) {
      if (counts.get(s.sourceId + '/' + c.columnId) !== c.articleCount) throw new Error('快照栏目计数不一致')
    }
  }
  if (snapshot.modelCallsEnabled) validateAi(snapshot, articles)
  else if (snapshot.clusters !== undefined || snapshot.dailyBriefs !== undefined) throw new Error('零模型快照含有 AI 字段')
  return base
}

function indexRow(a: PublicArticle) {
  const aiSummary = articleSummary(a)
  const attachmentNames = a.readingLimit && (a.readingLimit as string) !== 'policy' ? [] : a.attachments.map(f => maskContacts(f.name)).filter(Boolean)
  // 形态标识只用布尔位，不再把说明文案写进索引。
  const isScannedAttachment = !a.readingLimit && !aiSummary && isScannedUnreadable(a)
  return {
    id: a.id, title: a.title, publisher: a.publisher, sourceId: a.sourceId, sourceShortName: a.sourceShortName,
    sourceName: a.sourceName, publishedAt: a.publishedAt, bodyStatus: a.bodyStatus,
    docType: a.decision?.docType ?? a.officialClassification?.docType ?? null, docStage: a.decision?.docStage ?? null,
    coreTracks: a.decision?.coreTracks ?? [], domainTags: articleDomainTags(a),
    tier: a.decision?.tier ?? (isFeatured(a) ? 'L2' : null), hasAiSummary: Boolean(aiSummary),
    attachmentCount: a.attachments.length,
    ...(attachmentNames.length ? { attachmentNames } : {}),
    originalUrl: a.originalUrl, url: detailPath(a.id).replace(/index\.html$/, ''),
    ...(aiSummary ? { aiSummary } : {}),
    isPriority: isPriority(a),
    ...(isScannedAttachment ? { isScannedAttachment: true } : {}),
    ...(isIllustrated(a) ? { isIllustrated: true } : {}),
  }
}

function packSearchRows(rows: (ReturnType<typeof indexRow> & {
  omitRecommendation?: boolean; sameDocument?: number[]; readingLimit?: string
})[]) {
  const s: [string, string, string][] = [], sMap = new Map<string, number>()
  const p: string[] = [], pMap = new Map<string, number>()
  const t: string[] = [], tMap = new Map<string, number>()
  const dt: string[] = [], dtMap = new Map<string, number>()
  const ds: string[] = [], dsMap = new Map<string, number>()
  const o: string[] = [], oMap = new Map<string, number>()
  const n: string[] = []
  const l: string[] = [], lMap = new Map<string, number>()
  const intern = (list: string[], map: Map<string, number>, value: string) => {
    const existing = map.get(value)
    if (existing !== undefined) return existing
    const idx = list.length
    list.push(value)
    map.set(value, idx)
    return idx
  }
  const r = rows.map(row => {
    const sk = JSON.stringify([row.sourceId, row.sourceShortName, row.sourceName])
    let si = sMap.get(sk)
    if (si === undefined) { si = s.length; s.push([row.sourceId, row.sourceShortName, row.sourceName]); sMap.set(sk, si) }
    const parsed = URL.parse(row.originalUrl)
    const oi = parsed ? intern(o, oMap, parsed.origin) : -1
    const rel = parsed && oi >= 0 ? row.originalUrl.slice(parsed.origin.length) : row.originalUrl
    const tierBits = row.tier === 'L0' ? 4 : row.tier === 'L1' ? 8 : row.tier === 'L2' ? 12 : 0
    const flags = (row.bodyStatus === 'media_only' ? 1 : 0) | (row.isPriority ? 2 : 0)
      | tierBits | (row.omitRecommendation ? 16 : 0) | (row.isScannedAttachment ? 32 : 0) | (row.isIllustrated ? 64 : 0)
    const tuple: unknown[] = [
      row.id, row.title, intern(p, pMap, row.publisher), si, row.publishedAt, flags,
      row.docType ? intern(dt, dtMap, row.docType) : -1,
      row.docStage ? intern(ds, dsMap, row.docStage) : -1,
      row.coreTracks.map(tag => intern(t, tMap, tag)),
      row.domainTags.map(tag => intern(t, tMap, tag)),
      row.attachmentCount, oi, rel,
    ]
    const aiSummary = row.aiSummary ?? ''
    const ni = -1
    const li = row.readingLimit ? intern(l, lMap, row.readingLimit) : -1
    const same = row.sameDocument?.length ? row.sameDocument : undefined
    const an = row.attachmentNames?.length ? row.attachmentNames : undefined
    if (an) tuple.push(aiSummary, ni, li, same ?? [], an)
    else if (same) tuple.push(aiSummary, ni, li, same)
    else if (li >= 0) tuple.push(aiSummary, ni, li)
    else if (aiSummary) tuple.push(aiSummary)
    return tuple
  })
  return { v: 1, s, p, t, dt, ds, o, n, l, r }
}

async function generate(dir: string, [snapshot, moved]: [SiteDataSnapshot, Moved], base: URL, pageSize: number, briefDay:string) {
  const files: FileEntry[] = []
  const routes: string[] = []
  // 占位页、空列表与重复的最新一期不进站点地图。
  const unlisted = new Set<string>()
  async function emit(path: string, data: string | Buffer) {
    const target = resolve(dir, path)
    if (!target.startsWith(dir + sep)) throw new Error('静态路由超出构建目录')
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data, { flag: 'wx' })
    files.push(fileEntry(path, data))
    if (!path.startsWith('assets/')) routes.push(path)
  }
  const sources=snapshot.sources
  const articles=snapshot.articles.map(a=>{
    if(!a.decision||!a.ai?.attachmentNotes||a.ai.attachmentUsed||hasSubstantiveBody(a))return a
    const scanned=/扫描件|暂无可提取/.test(a.ai.attachmentNotes.replace(/附件《[^。]*》/g,'附件'))
      || a.decision.tierReason.includes(scannedAttachmentOnly)
    return {
      ...a,
      ai:undefined,
      ...(unavailable(a.ai.attachmentNotes)?{attachmentUnavailable:true}:{}),
      ...(scanned&&!/扫描件|暂无可提取/.test(a.decision.tierReason)
        ?{decision:{...a.decision,tierReason:`${a.decision.tierReason}（扫描件附件·未精读）`}}
        :{}),
    }
  })
  const documents=sameDocuments(articles)
  const uniqueArticles=distinct(articles,documents)
  const generatedAt = new Date().toISOString()
  const archive=snapshot.dailyBriefs??[]
  // Keep the last pre-cutover issue if still valid. Otherwise reconstruct from public items only.
  const prior=new Date(Date.parse(firstEdition)-86400000).toISOString().slice(0,10)
  const editionStart=archive.some(b=>b.briefDate===prior)?firstEdition:prior
  const current=editions(articles,sources,briefDay,editionStart,documents)
  const daily=prepareAi(articles,snapshot.clusters??[],[...current,...archive],documents)
  const aiData=snapshot.modelCallsEnabled ? daily : undefined
  const ai = aiData && (aiData.enriched.length || aiData.clusters.size || aiData.briefs.length
    || articles.some(article => article.decision||article.officialClassification)) ? aiData : undefined
  const listed = new Set(aiData?.featured.map(a=>a.id))
  const indexRows = articles.map(a=>{
    const group=documents.get(a.id)
    return {...indexRow(a),...(isFeatured(a)&&!listed.has(a.id)?{omitRecommendation:true}:{}),
      ...(group?{sameDocument:group.map(x=>x.id)}:{}),
      ...(a.readingLimit?{readingLimit:a.readingLimit}:{})}
  })
  const index = JSON.stringify(indexRows)
  const searchData = 'window.__bsSearchLoad(' + JSON.stringify(packSearchRows(indexRows)).replace(/</g, '\\u003c') + ')\n'
  const searchDataVersion = createHash('sha256').update(searchData).digest('hex')
  const siteScript = await readFile(new URL('./site.js', import.meta.url), 'utf8')
  const searchScript = await readFile(new URL('./search.js', import.meta.url), 'utf8')
  const assetVersion = createHash('sha256').update(styles).update('\0').update(siteScript).digest('hex').slice(0, 16)
  const searchVersion = createHash('sha256').update(searchScript).digest('hex').slice(0, 16)
  const showDaily=!!ai || daily.briefs.length>0 || briefDay>=firstEdition
  const sourceNeighbors = new Map<number, { prev?: PublicArticle; next?: PublicArticle }>()
  const directory = ai ? await topicDirectory(articles) : undefined
  const site: SiteShell = { topics:directory?.byArticle, base, sources, generatedAt, asOf: briefDay, ai:Boolean(ai), daily:showDaily, assetVersion, searchVersion, searchDataVersion, documents, sourceNeighbors }
  async function listing(items: PublicArticle[], prefix: string, scope: Parameters<typeof listPage>[5] = {}) {
    const pages = Math.max(1, Math.ceil(items.length / pageSize))
    if (!items.length && prefix) unlisted.add(listPath(prefix))
    for (let page = 1; page <= pages; page++) {
      await emit(listPath(prefix, page), listPage(site, items, prefix, page, pageSize, scope))
    }
  }
  const placeholder = (path: string, title: string, body: string) => {
    unlisted.add(path)
    return emit(path, layout(path, site, title, body, { noindex: true }))
  }

  await listing(uniqueArticles, '')
  await emit(sourcesPath, sourcesPage(site))
  await emit(aboutPath, aboutPage(site))
  const sourceStats = []
  for (const s of sources) {
    const items = articles.filter(a => a.sourceId === s.sourceId)
    const listedItems = distinct(items, documents)
    for (let i = 0; i < listedItems.length; i++) sourceNeighbors.set(listedItems[i].id, { prev: listedItems[i + 1], next: listedItems[i - 1] })
    for (const a of items) if (!sourceNeighbors.has(a.id)) {
      const lead = documents.get(a.id)?.find(b => sourceNeighbors.has(b.id))
      if (lead) sourceNeighbors.set(a.id, sourceNeighbors.get(lead.id)!)
    }
    const prefix = 'sources/' + s.sourceId + '/'
    await listing(listedItems, prefix, { source: s })
    sourceStats.push({ sourceId: s.sourceId, name: s.name, articles: items.length,
      columns: s.columns.map(c => ({ columnId: c.columnId, name: c.name, articles: c.articleCount })) })
  }
  for (const a of articles) await emit(detailPath(a.id), detailPage(a, site, ai))
  await listing(uniqueArticles, 'search/', { search: true })
  if (ai) {
    await listing(ai.featured, 'featured/', { featured: true })
    // Retain old bookmarks after withdrawing attachment-based readings.
    const last=Math.max(1,Math.ceil(ai.featured.length/pageSize))
    const prior=Math.ceil(distinct(snapshot.articles.filter(isFeatured),documents).length/pageSize)
    for(let n=last+1;n<=prior;n++){
      const path=listPath('featured/',n)
      await placeholder(path,'精选分页已调整',
        '<h1>精选分页已调整</h1><p>'+link(path,listPath('featured/',last),'查看末页')+' · '+link(path,'featured/index.html','返回精选首页')+'</p>')
    }

    await emit('clusters/index.html', clustersPage(site, ai, undefined, directory?.body))
    for (const cluster of ai.clusters.values()) await emit(clusterPath(cluster.id), clustersPage(site, ai, cluster))
    for (const [id, target] of moved) {
      const current = target && ai.clusters.get(target)
      await placeholder(clusterPath(id), '热点归组', '<h1>归组已更新</h1><p>'
        + link(clusterPath(id), current ? clusterPath(current.id) : 'clusters/index.html', current ? redactContacts(cleanAiText(current.title)) : '查看热点归组') + '</p>')
    }
    await emit('tags/index.html', tagsPage(site, ai))
    for (const tag of domainTags) await listing(ai.byTag.get(tag)!, `tags/${tagSlugs[tag]}/`, { tag })
  }
  if(showDaily){
    await emit('daily/index.html',dailyPage(site,daily,undefined,current,briefDay))
    // /daily/ 与最新一期内容相同，站点地图只收录入口。
    if(daily.briefs[0])unlisted.add(dailyPath(daily.briefs[0].briefDate))
    for(const brief of daily.briefs){
      await emit(dailyPath(brief.briefDate),dailyPage(site,daily,brief,current,briefDay))
    }
  }
  // Old bookmarks must not serve cached summaries or point to missing pages.
  if(ai&&pageSize===20&&articles.length>=2500){
    const fallback=(path:string,to:string,label:string)=>routes.includes(path)?undefined:
      placeholder(path,label,'<h1>内容已调整</h1><p>'+link(path,to,label)+'</p>')
    for(const [prefix,last] of Object.entries({'featured/':47,'tags/construction-market-qualifications/':29,'tags/real-estate/':17,'tags/green-building/':8,'tags/quality-safety/':30,'tags/construction-tech-projects/':7})){
      for(let n=2;n<=last;n++)await fallback(listPath(prefix,n),listPath(prefix),'返回当前列表')
    }

    await fallback(clusterPath(4),'clusters/index.html','查看当前归组')
    // 历史链接以当时的首篇文章编号生成，补入更早的原文后保留入口。
    for (const articleId of [
      288, 9506, 9513, 9543, 9569, 10621, 81005, 81021, 81022, 81027, 81029, 81035,
      81050, 81143, 81161, 81178, 81188, 81242, 83975, 84266, 84270, 84273, 84284,
    ]) {
      const group = ai.clustersByArticle.get(articleId)?.[0]
      await fallback(clusterPath(1_000_000 + articleId), group ? clusterPath(group.id) : 'clusters/index.html', '查看当前归组')
    }
  }
  const pages = routes.length
  const lastmod = new Map(articles.map(a => [detailPath(a.id), a.publishedAt]))
  for (const brief of daily.briefs) lastmod.set(dailyPath(brief.briefDate), brief.briefDate)
  if (daily.briefs[0]) lastmod.set('daily/index.html', daily.briefs[0].briefDate)
  const canonicalPages = routes.filter(path => path.endsWith('index.html') && !unlisted.has(path)
    && !path.startsWith('search/') && !/(?:^|\/)page\/\d+\//.test(path))
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${canonicalPages.map(path => `  <url><loc>${escape(absolute(base, path))}</loc><lastmod>${lastmod.get(path) ?? briefDay}</lastmod></url>`).join('\n')}
</urlset>
`
  if (canonicalPages.length > 50_000 || Buffer.byteLength(sitemap) > 50 * 1024 * 1024) throw new Error('站点地图超出规范上限')
  await emit('robots.txt', `User-agent: *\nAllow: /\nDisallow: /search/\nSitemap: ${absolute(base, 'sitemap.xml')}\n`)
  await emit('sitemap.xml', sitemap)
  await emit('feed.xml', rss(uniqueArticles, base, generatedAt))
  if (ai) await emit('featured/feed.xml', rss(ai.featured, base, generatedAt, { path: 'featured/feed.xml',
    title: brandName + ' · AI 精选', description: '住建主管部门值得关注的政策、标准与动态' }))
  if (showDaily) await emit('daily/feed.xml', dailyRss(daily.briefs, daily.articles, base, generatedAt))
  await emit('404.html', notFoundPage(site))
  // Pages 按路径匹配，不看查询串；这四个文件的引用都带内容哈希，可长期缓存。HTML 沿用 Pages 默认的每次校验。
  // 品牌图与分享图地址不带版本号，缓存一天，过期后后台校验。
  await emit('_headers', `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: SAMEORIGIN
  Permissions-Policy: camera=(), microphone=(), geolocation=()
${['style.css', 'site.js', 'search.js', 'search-data.js'].map(file => `/assets/${file}
  Cache-Control: public, max-age=31536000, immutable
`).join('')}${[faviconPath, logoPath, ogCard.path, ...sponsorAssets.keys()].map(file => `/${file}
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
`).join('')}`)
  await emit('search-index.json', index + '\n')
  await emit('assets/search-data.js', searchData)
  await emit('assets/search.js', searchScript)
  await emit('assets/site.js', siteScript)
  await emit('assets/style.css', styles)
  for (const [path, svg] of brandAssets) await emit(path, svg)
  for (const path of sponsorAssets.keys()) await emit(path, await readFile(new URL('./' + path, import.meta.url)))
  await emit(ogCard.path, await readFile(new URL('./' + ogCard.path, import.meta.url)))
  const manifestName = 'build-manifest.json'
  routes.push(manifestName)
  const manifest = {
    schemaVersion: 1, buildId: randomUUID(), generatedAt, snapshotGeneratedAt: snapshot.generatedAt,
    siteBaseUrl: snapshot.siteBaseUrl, modelCallsEnabled: snapshot.modelCallsEnabled, pageSize, counts: {
      sources: sources.length, columns: sources.reduce((n,s) => n + s.columns.length, 0), articles: articles.length,
      mediaOnlyArticles: articles.filter(a => a.bodyStatus === 'media_only').length,
      totalAttachments: articles.reduce((n,a) => n + a.attachments.length, 0),
      pages, routes: routes.length, files: files.length + 1,
    }, ...(showDaily?{daily:{asOf:briefDay,issues:daily.briefs.map(b=>b.briefDate)}}:{}),
    sourceStats, routes, checksumExcludes: [manifestName], files,
    ...(aiData ? { ai: { enrichedArticles: aiData.enriched.length, featuredArticles: aiData.featured.length,
      clusters: aiData.clusters.size, dailyBriefs: aiData.briefs.length,
      tags: [...aiData.byTag.values()].filter(items => items.length).length } } : {}),
  }
  const data = JSON.stringify(manifest, null, 2) + '\n'
  await writeFile(join(dir, manifestName), data, { flag: 'wx' })
  return { ...manifest, manifestFile: fileEntry(manifestName, data) }
}

async function resolveOutput(target: string): Promise<string> {
  const directory = dirname(target)
  const parent = await realpath(directory).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' || directory === target) throw error
    // 悬空符号链接无法解析真实去向，一律拒绝。
    if (await lstat(directory).then(s => s.isSymbolicLink(), () => false)) throw new Error('输出目录与工作目录冲突')
    return resolveOutput(directory)
  })
  return join(parent, basename(target))
}

export async function buildSite(snapshot: SiteDataSnapshot, options: Options = {}) {
  const pageSize = options.pageSize ?? 20
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error('pageSize 须为正整数')
  if(!snapshot || !isTimestamp(snapshot.generatedAt))throw Error('快照时间无效')
  const briefDay=options.briefDay??beijingDay(new Date(snapshot.generatedAt))
  if(!isDate(briefDay))throw Error('invalid_brief_date')
  // Never validate or reuse superseded prose as a source for a reconstructed edition.
  if(snapshot.modelCallsEnabled && Array.isArray(snapshot.dailyBriefs))
    snapshot={...snapshot,dailyBriefs:snapshot.dailyBriefs.filter(b=>!b||!isDate(b.briefDate)||b.briefDate<firstEdition)}
  const base = validate(snapshot)
  if (snapshot.articles.some(a => (a.ai?.provider === localProvider || localLabel(a.ai?.provider) || localLabel(a.decision?.provider)) && !verifiedEdition(a))) throw Error('offline_unverified')
  if (options.offline) {
    if (process.env.MODEL_CALLS_ENABLED !== 'false' || !options.outDir) throw Error('offline_preview_only')
    snapshot = withLocalNotes(snapshot, options.offline.notes, options.offline.expected)
    const inputs=options.offline.sources
    if (inputs) snapshot=withLocalSources(snapshot,inputs.rows,inputs.expected)
    validate(snapshot)
  }
  const articles=snapshot.articles.map(a=>{const b={...a};applyLimit(b);return b})
  // Preserve restricted exclusions (personal/roster/lottery/title_only and restricted image);
  // keep non-restricted image policies with a title-only decision consistent across views.
  const denied = new Set(articles.filter(a => a.readingLimit).map(a => a.id))
  const clusters=snapshot.clusters?.filter(c=>c.members.every(m=>!denied.has(m.articleId)))
  snapshot={...snapshot,articles,clusters,dailyBriefs:snapshot.dailyBriefs?.filter(b=>b.sourceArticleIds.every(id=>!denied.has(id)))}
  const requested = resolve(options.outDir ?? 'dist-site')
  const out = await resolveOutput(requested)
  const parent = dirname(out)
  const projectRoot = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '')
  const project = await realpath(projectRoot).catch(() => projectRoot)
  const cwd = await realpath(process.cwd()).catch(() => process.cwd())
  const protectedPaths = ['src', 'test', 'db', 'node_modules', 'var', 'reports', '.git', '.codex', '.alma-snapshots']
    .map(path => join(project, path))
  const contains = (directory: string, path: string) => path.toLowerCase() === directory.toLowerCase()
    || path.toLowerCase().startsWith(directory.toLowerCase() + sep)
  const buildsPrefix = join(project, 'var', 'builds').toLowerCase() + sep
  const preview = join(project, 'var', 'preview-m4')
  const isBuildStage = (path: string) => {
    const lower = path.toLowerCase()
    if (!lower.startsWith(buildsPrefix)) return false
    const parts = lower.slice(buildsPrefix.length).split(sep)
    return parts.length === 2 && /^[a-z0-9][a-z0-9_-]*$/.test(parts[0]) && basename(path) === 'site'
  }
  const allowedInternal = requested === out && (out === preview || isBuildStage(out))
  const isProtected = (target: string) => protectedPaths.some(path => contains(path, target))
  let throughProtectedParent = false
  if (!allowedInternal && requested !== out) {
    for (let dir = dirname(requested); dir !== dirname(dir); dir = dirname(dir)) {
      const resolved = await realpath(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return dir
      })
      if (isProtected(resolved)) { throughProtectedParent = true; break }
    }
  }
  if (out === '/' || [project, cwd].some(path => contains(out, path))
    || (!allowedInternal && (throughProtectedParent || [requested, out].some(isProtected)))) {
    throw new Error('输出目录与工作目录冲突')
  }
  await mkdir(parent, { recursive: true })

  // 同目录互斥构建。所有写入成功后才替换旧刊，失败时保留上一期。
  const work = join(parent, '.' + basename(out) + '.building')
  await mkdir(work)
  const next = join(work, 'next')
  const previous = join(work, 'previous')
  let saved = false
  try {
    const existing = await lstat(out).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (existing && !existing.isDirectory()) throw new Error('输出路径须为独立目录')
    await mkdir(next)
    const result = await generate(next, groupEvents({ ...snapshot, articles: snapshot.articles.map(a => normalizeArticleTags(a)) }, briefDay), base, pageSize, briefDay)
    if (existing) {
      await rename(out, previous)
      saved = true
    }
    await rename(next, out)
    saved = false
    return result
  } catch (error) {
    if (saved) {
      await rename(previous, out)
      saved = false
    }
    throw error
  } finally {
    if (!saved) await rm(work, { recursive: true, force: true })
  }
}
