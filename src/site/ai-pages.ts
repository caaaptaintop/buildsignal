import {type Edition} from './daily.js'
import {editionPage} from './daily-view.js'
import type { DomainTag, PublicArticle, PublicDailyBrief, PublicEventCluster } from '../contracts/index.js'
import { articleDomainTags, cleanAiText, hasSensitiveContact, isPriority, m3Entries, redactContacts, tagGroups, tagSlugs, type SiteAi } from './ai.js'
import { documentNumbers } from '../shared/event-groups.js'
import { sourceIdentity } from './local-sources.js'
import { coverage } from './reviewed-topics.js'
import { eventRoles, eventText } from './event-links.js'
import { clusterPath, dailyPath, detailPath, escape, externalLink, layout, link, listPath, relative, siteYear, sourcePath, sponsorNote, type SiteShell } from './layout.js'
import { articleClassification, dateMark } from './pages.js'

const aiText = (text: string) => escape(cleanAiText(text))
const time = (date: string) => `<time datetime="${date}">${date}</time>`
const allowedRoles = new Set<string>(eventRoles)
const safeRole = (role: string) => {
  const clean = cleanAiText(role)
  return allowedRoles.has(clean) ? clean : '关联发布'
}
const safeBriefText = (text: string) => {
  const clean = cleanAiText(text)
  return clean && !hasSensitiveContact(clean) ? clean : ''
}
const safeBriefTitle = (text: string, fallback: string) => {
  const clean = cleanAiText(text)
  if (!clean) return fallback
  return hasSensitiveContact(clean) ? fallback : clean
}

function overviewText(value: string) {
  const clean = safeBriefText(value)
  if (!clean) return ''
  const points = clean.split('；').map(part => part.trim()).filter(Boolean)
  if (points.length < 3) return `<p>${escape(clean)}</p>`
  const lead = points[0].match(/^([^：:]+)(?:：|:(?!\d))\s*(.+)$/s)
  if (lead) points[0] = lead[2]
  return `${lead ? `<p class="overview-lead">${escape(lead[1])}</p>` : ''}
<ul class="overview-points">${points.map(point => `<li>${escape(point)}</li>`).join('')}</ul>`
}

export function dailyPage(site: SiteShell, ai: SiteAi, archive?: PublicDailyBrief, current:Edition[]=[], asOf?:string) {
  const path = archive ? dailyPath(archive.briefDate) : 'daily/index.html'
  const title = m3Entries['daily/index.html']
  const brief = archive ?? ai.briefs[0]
  if (!brief) return layout(path, site, title, `<div class="page-heading"><h1>${title}</h1></div><p class="empty">暂无日报。</p>`,
    { description: '按期浏览住建主管部门的重点发文与建设动态，并回查来源。' })

  const position = ai.briefs.indexOf(brief)
  const previous = ai.briefs[position + 1]
  const next = ai.briefs[position - 1]
  const latest = ai.briefs[0].briefDate
  const calendarData = JSON.stringify({ current: brief.briefDate, latest,
    dates: Object.fromEntries(ai.briefs.map(({ briefDate }) => [briefDate, relative(path, dailyPath(briefDate))])),
  }).replace(/</g, '\\u003c')
  const issueNav = `<nav class="issue-nav" aria-label="日报期次">
<div class="issue-controls">
${previous ? link(path, dailyPath(previous.briefDate), '← 上一期') : ''}
<button type="button" class="calendar-toggle" id="daily-calendar-toggle" aria-label="选择日报日期（${brief.briefDate}）" aria-expanded="false" aria-controls="daily-calendar" hidden>
<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12.5" rx="2"/><path d="M3 8.5h14M7 3v3m6-3v3"/></svg>
<time datetime="${brief.briefDate}">${brief.briefDate}</time><span aria-hidden="true">▾</span></button>
<noscript><time datetime="${brief.briefDate}">${brief.briefDate}</time></noscript>
${next ? link(path, dailyPath(next.briefDate), '下一期 →') : ''}
</div>
<section id="daily-calendar" class="daily-calendar" aria-label="日报日历" hidden>
<div class="calendar-header">
<button type="button" data-calendar-step="-1" aria-label="上个月">‹</button>
<span id="daily-calendar-month" aria-live="polite"></span>
<button type="button" data-calendar-step="1" aria-label="下个月">›</button>
</div>
<table aria-labelledby="daily-calendar-month"><thead><tr>${[...'一二三四五六日'].map(day =>
    `<th scope="col" aria-label="星期${day}">${day}</th>`).join('')}</tr></thead><tbody></tbody></table>
${brief.briefDate === latest ? '' : `<div class="calendar-footer">${link(path, dailyPath(latest), '最新一期')}</div>`}
</section>
<script type="application/json" id="daily-calendar-data">${calendarData}</script></nav>`

  const issue=current.find(e=>e===brief)
  if(issue)return editionPage(site,path,issue,ai.articles,issueNav,asOf)
  const articles = brief.sourceArticleIds.map(id => ai.articles.get(id)!)
  const counts = new Map<string, number>()
  for (const a of articles) counts.set(a.sourceId, (counts.get(a.sourceId) ?? 0) + 1)
  const coverage = site.sources.filter(s => counts.has(s.sourceId))
    .sort((a, b) => counts.get(b.sourceId)! - counts.get(a.sourceId)!)
  const sourceCoverage = `<div class="source-coverage" aria-label="本期信源分布">${coverage.map(s =>
    link(path, sourcePath(s.sourceId), `${s.shortName} ${counts.get(s.sourceId)}`)).join('')}
</div>`

  const shown = new Set<number>(), shownClusters = new Set<number>()
  function takeArticles(ids: number[]) {
    return [...new Set(ids)].filter(id => !shown.has(id)).map(id => {
      shown.add(id)
      return ai.articles.get(id)!
    })
  }
  function storyContent(story: PublicDailyBrief['topPicks'][number]) {
    const rawIds = [...story.articleIds, ...story.clusterIds.flatMap(id =>
      ai.clusters.get(id)!.members.map(member => member.articleId))]
    const hadOverlap = rawIds.some(id => shown.has(id))
    const entries = takeArticles(rawIds)
    const groups = story.clusterIds.filter(id => !shownClusters.has(id)).map(id => {
      shownClusters.add(id)
      return link(path, clusterPath(id), redactContacts(cleanAiText(ai.clusters.get(id)!.title)))
    })
    return { hadOverlap, entries, groups: groups.length ? `<p class="brief-actions">${groups.join('')}</p>` : '' }
  }
  function briefRefs(entries: PublicArticle[]) {
    return entries.length ? `<ul class="brief-refs">${entries.map(a =>
      `<li><span class="brief-ref-meta">${articleClassification(a)}</span>${link(path, detailPath(a.id), a.title, ' class="brief-ref-title"')}
${time(a.publishedAt)}${externalLink(a.originalUrl, '原文 ↗')}</li>`).join('')}</ul>` : ''
  }
  const picks = brief.topPicks.map(story => {
    const { entries, groups } = storyContent(story)
    if (!entries.length && !groups) return ''
    const single = story.articleIds.length === 1 ? entries.find(a => a.id === story.articleIds[0])
      : entries.length === 1 ? entries[0] : undefined
    const metadata = single ? `<div class="reference-meta">${articleClassification(single)}${time(single.publishedAt)}
${isPriority(single) ? '<span class="priority">重点</span>' : ''}</div>` : ''
    const safeTitle = safeBriefTitle(story.title, single && !hasSensitiveContact(single.title) ? single.title : redactContacts(cleanAiText(story.title)))
    const heading = single ? link(path, detailPath(single.id), safeTitle) : escape(safeTitle)
    const actions = single ? `<p class="brief-actions">${externalLink(single.originalUrl, '原文 ↗')}</p>` : ''
    const safeSummary = safeBriefText(story.summary)
    return `<li>${metadata}<h3>${heading}</h3>${safeSummary ? `<p class="pick-summary">${escape(safeSummary)}</p>` : ''}${actions}
${briefRefs(entries.filter(a => a !== single))}${groups}</li>`
  }).join('')
  function group(title: string, summary: string, entries: PublicArticle[], groups = '') {
    if (!entries.length && !groups) return ''
    const visibleCount = entries.length > 4 ? 3 : entries.length
    const remaining = entries.slice(visibleCount)
    const safeTitle = safeBriefTitle(title, '其他动态')
    const safeSummary = safeBriefText(summary)
    return `<div class="brief-group"><h3>${escape(safeTitle)} <small>${entries.length} 篇</small></h3>
${safeSummary ? `<p class="group-summary">${escape(safeSummary)}</p>` : ''}
${briefRefs(entries.slice(0, visibleCount))}
${remaining.length ? `<details class="more-refs"><summary>展开其余 ${remaining.length} 篇 ▾</summary>${briefRefs(remaining)}</details>` : ''}
${groups}</div>`
  }
  const byTag = new Map<DomainTag | undefined, PublicArticle[]>()
  const relatedGroups: string[] = []
  const sections = brief.sections.map(story => {
    const { hadOverlap, entries, groups } = storyContent(story)
    if (!hadOverlap) return group(story.title, story.summary, entries, groups)
    for (const article of entries) {
      const [tag] = articleDomainTags(article)
      const tagged = byTag.get(tag) ?? []
      tagged.push(article)
      byTag.set(tag, tagged)
    }
    if (groups) relatedGroups.push(groups)
    return ''
  }).join('')
  const other: PublicArticle[] = []
  const regrouped = [...byTag].map(([tag, entries]) => {
    if (tag && entries.length >= 2) return group(tag, '', entries)
    other.push(...entries)
    return ''
  }).join('')
  const rest = sections + regrouped + group('其他动态', '', [...other, ...takeArticles(brief.sourceArticleIds)])
    + relatedGroups.join('')
  const safeHeadline = safeBriefTitle(brief.headline, `${brief.briefDate} 日报`)
  const safeOverview = safeBriefText(brief.overview)
  const body = `<article class="daily-reading"><div class="page-heading"><h1>${title}</h1>
${issueNav}</div>
<section class="daily-overview"><h2 class="sr-only">速览</h2><h3>${escape(safeHeadline)}</h3>
${overviewText(brief.overview)}${sourceCoverage}</section>
${picks ? `<section class="article-section"><h2>值得关注</h2><ol class="pick-list">${picks}</ol></section>` : ''}
${rest ? `<section class="article-section"><h2>其余动态</h2>${rest}</section>` : ''}
${sponsorNote('日报')}</article>`
  return layout(path, site, title, body, { description: safeOverview || safeHeadline })
}

function topicReading(group: PublicEventCluster, entries: PublicArticle[]) {
  const topic = coverage.find(t => t.title === group.title)
  const revisions = new Map((topic ? entries : []).map(a => [sourceIdentity(a), a]))
  const covered = new Set<PublicArticle>()
  type Node = { date: string; headline: string; text: string; role: string; url: string; source: string; original: string; article?: PublicArticle }
  const sections = new Map<string, Node[]>()
  const originals = new Map<string, Node>()
  const add = (title: string, node: Node) => {
    const items = sections.get(title) ?? []
    items.push(node)
    sections.set(title, items)
    originals.set(node.url, node)
  }
  const verified = topic?.sections.some(section => section.items.some(i => i.revision && revisions.has(i.revision)))
  let complete = verified
  if (topic && verified) for (const section of topic.sections) {
    for (const item of section.items) {
      if (item.revision === undefined) {
        if (!entries.some(a => a.originalUrl === item.url)) add(section.title, item)
        continue
      }
      const a = revisions.get(item.revision)
      if (!a) { complete = false; continue }
      covered.add(a)
      add(section.title, { ...item, article: a, date: item.date ?? a.publishedAt,
        url: a.originalUrl, source: a.sourceShortName, original: a.title })
    }
  }
  const roles = new Map(group.members.map(m => [m.articleId, safeRole(m.role)]))
  for (const a of entries) {
    if (covered.has(a)) continue
    const branch = verified || (group.sourceCount > 1 && entries.length > 4) ? a.sourceShortName : '事件进展'
    add(branch, {date: a.publishedAt, headline: a.title, text: eventText(a), role: roles.get(a.id)!,
      url: a.originalUrl, source: a.sourceShortName, original: a.title, article: a})
  }
  const latest = entries[0]
  const progress = complete && covered.size === entries.length ? topic!.latest : eventText(latest) || latest.title
  const intro = complete ? topic!.intro : safeBriefText(group.summary)
  return {sections, originals, progress, intro: intro === progress || intro === group.title ? '' : intro}
}

export function clustersPage(site: SiteShell, ai: SiteAi, cluster?: PublicEventCluster, directory = '') {
  const path = cluster ? clusterPath(cluster.id) : 'clusters/index.html'
  const entryTitle = m3Entries['clusters/index.html']
  const title = cluster ? safeBriefTitle(cluster.title, redactContacts(cleanAiText(cluster.title))) : entryTitle
  const commentary = (a: PublicArticle) => Number(/解读|图解|答记者问|问答/.test(a.title))
  const articles = (group: PublicEventCluster) => group.members.map(({ articleId }) => ai.articles.get(articleId)!)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || commentary(a) - commentary(b) || b.id - a.id)
  const buildYear = siteYear(site)
  const tagLine = (group: PublicEventCluster) => group.tags.filter(tag => tag in tagSlugs).slice(0, 3)
    .map(tag => link(path, listPath(`tags/${tagSlugs[tag as DomainTag]}/`), tag, ' class="tag"')).join('')

  if (cluster) {
    const entries = articles(cluster)
    const tags = tagLine(cluster)
    const { sections, originals, intro, progress } = topicReading(cluster, entries)
    const timeline = [...sections].map(([heading, items]) => {
      items.sort((a, b) => a.date.localeCompare(b.date))
      return `<section class="timeline"><h2>${escape(heading)}</h2><ol class="references">${items.map(n => {
        const a = n.article
        const headline = a ? link(path, detailPath(a.id), n.headline, ' class="headline"') : escape(n.headline)
        return `<li>${dateMark(n.date, buildYear)}<div>${headline}
${n.text ? `<p>${escape(n.text)}</p>` : ''}<div class="reference-meta"><span class="event-role">${escape(n.role)}</span>${escape(n.source)}${externalLink(n.url, '原文 ↗')}</div></div></li>`
      }).join('')}</ol></section>`
    }).join('')
    return layout(path, site, title, `<article class="cluster-detail"><nav class="crumb" aria-label="当前位置">
${link(path, 'clusters/index.html', '← 热点归组')}</nav><div class="page-heading"><h1>${escape(title)}</h1></div>
<p class="cluster-stats">${time(cluster.latestPublishedAt)} 更新${tags ? `<span class="cluster-tags">${tags}</span>` : ''}</p>
${intro ? `<p>${escape(intro)}</p>` : ''}
<p class="progress"><strong>最新进展</strong>${escape(progress)}</p>
<details class="originals"><summary>全部原文（${originals.size}）</summary><ol>${[...originals.values()].map(n =>
      `<li>${escape(n.source)} · ${externalLink(n.url, n.original)}</li>`).join('')}</ol></details>
${timeline}</article>`, { description: intro || progress })
  }

  const listing = `<div data-quick-filter>
<div class="local-filter"><input type="search" aria-label="关键词过滤" placeholder="搜索热点、部门或文号" autocomplete="off"></div>
<div class="events">${[...ai.clusters.values()].map(group => {
    const entries = articles(group)
    const groupTitle = safeBriefTitle(group.title, redactContacts(cleanAiText(group.title)))
    const {progress, intro, originals} = topicReading(group, entries)
    const groupSummary = progress === entries[0].title ? intro : progress
    const keywords = new Set(entries.flatMap(a => [a.sourceShortName, a.title,
      ...documentNumbers((a.bodyParagraphs ?? a.excerptParagraphs).join(' '))]))
    return `<article class="event" data-quick-item data-keywords="${escape([...keywords].join(' '))}">${dateMark(group.latestPublishedAt, buildYear)}<div><h2>${link(path, clusterPath(group.id), groupTitle)}</h2>
<p class="cluster-stats">${originals.size} 篇原文</p>
${groupSummary ? `<p class="event-summary">${escape(groupSummary)}</p>` : ''}
<ul class="event-refs">${entries.slice(0, 3).map(a => `<li><span>${escape(a.sourceShortName)}</span>${link(path, detailPath(a.id), a.title)}${time(a.publishedAt)}${externalLink(a.originalUrl, '原文 ↗')}</li>`).join('')}</ul>
${originals.size > 3 ? link(path, clusterPath(group.id), '查看脉络 →', ' class="event-link"') : ''}</div></article>`
  }).join('')}</div><p class="empty" data-quick-empty${ai.clusters.size ? ' hidden' : ''}>没有匹配的归组。</p></div>`
  const body = directory ? `<h1 class="sr-only">${title}</h1>` + directory + (ai.clusters.size
    ? `<details class="originals" id="file-groups"><summary>按文件查找（${ai.clusters.size} 组）</summary>${listing}</details>` : '')
    : `<div class="page-heading"><h1>${title}</h1></div>${listing}`
  return layout(path, site, title, body,
  { description: '按事件查看住建主管部门的跨源发文，沿时间轴查阅各地政策、标准与落实进展。' })
}

export function tagsPage(site: SiteShell, ai: SiteAi) {
  const path = 'tags/index.html'
  const title = m3Entries[path]
  return layout(path, site, title, `<div class="page-heading"><h1>${title}</h1></div>
${Object.entries(tagGroups).map(([name, tags]) => `<section class="directory-group"><h2>${name}</h2><div class="directory-grid tag-grid">
${tags.map(tag => {
    const items = ai.byTag.get(tag)!
    return `<article class="directory-card"><h3>${link(path, listPath(`tags/${tagSlugs[tag]}/`), tag)}<small>${items.length} 篇</small></h3>
${items.length ? link(path, detailPath(items[0].id), items[0].title, ' class="latest-title"') : ''}</article>`
  }).join('')}</div></section>`).join('')}`, { description: '按智能建造、绿色建筑、城市更新等业务领域浏览住建政策、标准与行业动态。' })
}
