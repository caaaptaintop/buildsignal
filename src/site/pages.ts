import { localLabel } from './local-sources.js'
import { localProvider } from './offline-review.js'
import { docTypes, type BodyBlock, type DomainTag, type PublicArticle, type PublicDailyBrief } from '../contracts/index.js'
import { paragraphsToBlocks } from '../shared/html.js'
import { brandName, logoPath } from './brand.js'
import { articleDomainTags, cleanAiText, dropProcessNotes, featuredPriorityLabel, hasSensitiveContact, isFeatured, isPriority, redactContacts, tagGroups, tagSlugs, type SiteAi } from './ai.js'
import { isIllustrated, isScannedUnreadable, type Edition } from './daily.js'
import { absolute, clusterPath, dailyPath, detailPath, escape, externalLink, feeds, layout, link, listPath, relative,
  aboutPath, siteYear, sourceGroups, sourcePath, sourcesPath, sponsorNote, type SiteShell, type Source } from './layout.js'

const time = (value: string) => `<time datetime="${value}">${value}</time>`
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const attIcon = '<svg class="ico-att" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4.5 6 9.5a1.6 1.6 0 0 0 2.3 2.3l5-5a2.8 2.8 0 0 0-4-4L4.1 8a4 4 0 0 0 5.7 5.7l4.2-4.2"/></svg>'

// 左栏的大号日期；search.js 的 dateMark 须输出同样结构。
export function dateMark(date: string, buildYear?: number) {
  const [y, m, d] = date.split('-').map(Number)
  const wd = weekdays[new Date(date + 'T00:00:00Z').getUTCDay()]
  return `<time class="date-mark" datetime="${date}"><span>${y !== buildYear ? `${y}年` : ''}${m}月</span><b>${d}<i>日</i></b><span>${wd}</span></time>`
}

// 采集层给“只有附件”的文章垫了一句占位正文，供分层判断使用，不展示。
const real = (paragraphs: string[]) => paragraphs.filter(p => p.trim() && p.trim() !== '本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。')
const isLocal = (provider?: string) => provider === localProvider || Boolean(localLabel(provider))
// 本地校订稿已人工核对，不做分值清洗，以免误删正文里的真实数字。
const aiCopy = (article: PublicArticle, text = '') => isLocal(article.ai?.provider) ? dropProcessNotes(text) : cleanAiText(text)

export function articleSummary(article: PublicArticle) {
  return isFeatured(article) ? aiCopy(article, article.ai?.summary) : ''
}

type ListScope = { source?: Source; tag?: DomainTag; featured?: boolean; search?: boolean }

function renderUnifiedFilterBar(site: SiteShell, scope: ListScope, total: number) {
  const sources = scope.source ? '' : `<select id="source" aria-label="部门"><option value="">全部部门</option>
${sourceGroups(site.sources).map(([name, entries]) => `<optgroup label="${name}">${entries.map(s =>
    `<option value="${escape(s.sourceId)}">${escape(s.shortName)}</option>`).join('')}</optgroup>`).join('')}</select>`
  const taxonomy = site.ai ? `<select id="doc-type" aria-label="信息类型"><option value="">全部类型</option>
${docTypes.map(type => `<option>${type}</option>`).join('')}</select>
<select id="tag" aria-label="业务领域"><option value="">全部领域</option>
${Object.entries(tagGroups).map(([name, tags]) => `<optgroup label="${name}">${tags.map(tag =>
    `<option value="${tag}" data-path="tags/${tagSlugs[tag]}/"${scope.tag === tag ? ' selected' : ''}>${tag}</option>`).join('')}</optgroup>`).join('')}</select>` : ''
  const consultation = site.ai ? '<label><input type="checkbox" id="consultation">只看征求意见</label>' : ''
  // 日期与排序由脚本生效；未加载脚本时静态列表照常可读。
  const dates = `<select id="date-range" aria-label="发布日期"><option value="">全部日期</option><option value="7">近 7 天</option><option value="30">近 30 天</option><option value="day">指定日期</option></select>
<input type="date" id="date" aria-label="指定发布日期" hidden>${site.ai ? `
<select id="sort" aria-label="排序"><option value="">按日期</option><option value="importance">按重要度</option></select>` : ''}`
  const featured = site.ai && !scope.featured ? '<label><input type="checkbox" id="featured">仅看精选</label>' : ''
  const priorityOnly = site.ai && scope.featured ? `<label><input type="checkbox" id="priority-only">${featuredPriorityLabel}</label>` : ''
  return `<form id="search-controls" class="filter-bar" role="search" aria-label="筛选动态">
<div class="filter-main"><input id="query" type="search" aria-label="关键词过滤" placeholder="关键词" autocomplete="off">
<button type="button" class="filter-toggle" id="filter-toggle" aria-expanded="false" aria-controls="filter-drawer">筛选<span class="filter-badge" id="filter-badge" hidden></span></button></div>
<div class="filter-drawer" id="filter-drawer">
<div class="filter-fields">${sources}${taxonomy}${dates}</div>
<div class="filter-options">${consultation}${featured}${priorityOnly}<label><input type="checkbox" id="att">仅含附件</label></div>
<div class="filter-status"><output id="result-count" aria-live="polite">${total} 篇</output><button type="reset" hidden>重置</button></div>
</div></form>`
}

export function articleClassification(article: PublicArticle) {
  const docType=article.decision?.docType??article.officialClassification?.docType,docStage=article.decision?.docStage
  const stage = docStage === '征求意见' ? ' consultation' : docStage === '官方解读' ? ' interpretation' : ''
  return `<span>${escape(article.sourceShortName)}${docType ? `<span class="sep"> · </span><span class="doc-type">${escape(docType)}</span>` : ''}</span>${
    stage ? ` <span class="doc-stage${stage}">${escape(docStage!)}</span>` : ''}`
}

function tagLinks(path: string, article: PublicArticle, hasTagPages = true) {
  const tracks = new Set<DomainTag>(article.decision?.coreTracks)
  return articleDomainTags(article).map(tag => {
    const className = tracks.has(tag) ? 'tag core-track' : 'tag'
    return hasTagPages
      ? link(path, listPath(`tags/${tagSlugs[tag]}/`), tag, ` class="${className}"`)
      : `<span class="${className}">${escape(tag)}</span>`
  }).join('')
}

function copies(site:SiteShell,path:string,a:PublicArticle){
  const others=site.documents?.get(a.id)?.filter(b=>b.id!==a.id)
  if(!others?.length)return ''
  return '<div class="group-links">同文出处 · '+others.map(b=>link(path,detailPath(b.id),b.sourceShortName+' '+b.publishedAt)+' · '+externalLink(b.originalUrl,'官网原文 ↗')).join(' · ')+'</div>'
}
function articleRow(path: string, article: PublicArticle, site: SiteShell) {
  const summary = articleSummary(article)
  const scanned = !article.readingLimit && !summary && isScannedUnreadable(article)
  const form = isIllustrated(article) ? '图解' : article.bodyStatus === 'media_only' ? '图片正文' : ''
  const flags = [
    article.attachments.length ? `<span class="row-flag has-att">${attIcon}${article.attachments.length}<span class="sr-only"> 个附件</span></span>` : '',
    form ? `<span class="row-flag">${form}</span>` : '',
    scanned ? '<span class="row-flag is-warn">扫描件附件</span>' : '',
  ].filter(Boolean).join('')
  return `<li class="row"><div class="row-title">${isPriority(article) ? '<span class="priority">重点</span> ' : ''}${link(path, detailPath(article.id), article.title, ' class="headline"')}</div>
${summary ? `<p class="row-summary">${escape(summary)}</p>` : ''}${copies(site, path, article)}
<div class="row-meta">${articleClassification(article)}${tagLinks(path, article, site.ai)}${flags}<time class="sr-only" datetime="${article.publishedAt}">${article.publishedAt}</time>${externalLink(article.originalUrl, '原文 ↗', 'official-link')}</div></li>`
}

function renderDateGroups(path: string, items: PublicArticle[], site: SiteShell) {
  if (!items.length) return ''
  const buildYear = siteYear(site)
  const groups: [string, PublicArticle[]][] = []
  for (const a of items) {
    const last = groups[groups.length - 1]
    if (last && last[0] === a.publishedAt) last[1].push(a)
    else groups.push([a.publishedAt, [a]])
  }
  return groups.map(([date, rows]) => `<section class="date-group" data-date="${date}">
<h2 class="date-heading">${dateMark(date, buildYear)}</h2>
<ol class="rows">${rows.map(a => articleRow(path, a, site)).join('')}</ol></section>`).join('')
}

export function listPage(site: SiteShell, articles: PublicArticle[], prefix: string, page: number, pageSize: number, scope: ListScope) {
  const path = listPath(prefix, page)
  const pages = Math.max(1, Math.ceil(articles.length / pageSize))
  const items = articles.slice((page - 1) * pageSize, page * pageSize)
  const { source, tag, featured, search } = scope
  const title = tag ?? source?.name ?? (featured ? 'AI 精选' : search ? '站内检索' : '全部动态')
  const pagination = pages > 1 ? `<nav class="pager" aria-label="分页">
${page > 1 ? link(path, listPath(prefix, page - 1), '上一页') : ''}
<span>第 ${page} / ${pages} 页</span>${page < pages ? link(path, listPath(prefix, page + 1), '下一页') : ''}</nav>` : ''
  const body = `
<div class="page-heading"><h1>${escape(title)}</h1></div>
${renderUnifiedFilterBar(site, scope, articles.length)}
<div id="active-filters" class="active-filters" aria-label="已选筛选条件" hidden></div>
<section id="static-list">${renderDateGroups(path, items, site)}
${items.length ? '' : '<p class="empty">暂无动态。</p>'}${pagination}</section>
<section id="search-results" data-scope-source="${escape(source?.sourceId ?? '')}"
data-scope-tag="${tag ?? ''}" data-scope-featured="${featured ? 'true' : 'false'}" data-page-size="${pageSize}" hidden>
<div class="date-groups"></div><p class="empty" hidden>没有匹配的动态。</p>
<nav class="pager" aria-label="筛选结果分页" hidden><button type="button">上一页</button><span></span><button type="button">下一页</button></nav></section>`
  const description = source ? `浏览${source.name}公开发布的政策、标准规范、通知公告与建设动态。`
    : tag ? `按「${tag}」专题查阅住建主管部门的政策、标准、项目与相关动态。`
      : featured ? '查阅值得关注的住建政策、标准与建设动态，快速浏览要点并回查原文。'
        : search ? '按关键词、部门与附件条件检索住建主管部门发布的政策、标准和建设动态。'
          : '汇聚住建部及重点省市住建主管部门公开的政策、标准规范与建设动态。'
            + (site.ai ? '提供 AI 精选、日报与热点归组。' : '')
  return layout(path, site, title + (page > 1 ? ' · 第 ' + page + ' 页' : ''), body, { search: true, description })
}

export function sourcesPage(site: SiteShell) {
  const cards = sourceGroups(site.sources).map(([name, entries]) => `<section class="directory-group" data-quick-section>
<h2>${name}</h2><div class="directory-grid">${entries.map(source => `<article class="directory-card" data-quick-item data-keywords="${escape(source.sourceId.replace(/^official-/, ''))}">
<h3>${link(sourcesPath, sourcePath(source.sourceId), source.name)}</h3></article>`).join('')}</div></section>`).join('')
  return layout(sourcesPath, site, '部门信源', `<div class="page-heading"><h1>部门信源</h1></div>
<div data-quick-filter><div class="local-filter"><input type="search" aria-label="快速筛选部门" placeholder="搜索部门" autocomplete="off"></div>
${cards}<p class="empty" data-quick-empty${cards ? ' hidden' : ''}>没有匹配的部门。</p></div>`, { description: '按地区浏览站点收录的住建主管部门，查阅各部门公开发布的政策、通知与建设动态。' })
}

const feedbackUrl = 'https://f.wps.cn/g/x8aLfm2o'
// 只记读者能感知的变化，每月一条，新的在前。
const updates: [string, string][] = [
  ['2026 年 12 月', '网站上线，并陆续增加部门信源；检索支持附件名称、发布日期筛选；同一文件的转发、解读归到一起；增加深色模式与分频道 RSS。'],
]

export function aboutPage(site: SiteShell) {
  const to = (path: string, label: string) => link(aboutPath, path, label)
  return layout(aboutPath, site, '关于本站', `<div class="page-heading"><h1>关于本站</h1></div>
<div class="about">
<p>${brandName} 汇集住房和城乡建设部及各地住建主管部门公开发布的政策、标准规范与建设动态，按日期、部门和业务领域整理，便于集中查阅与回溯。本站为非官方信息聚合，内容以各部门官网原文为准。</p>
<section><h2>内容来源</h2>
<p>收录 ${to(sourcesPath, site.sources.length + ' 个部门信源')}，均来自各部门官网公开栏目，每篇附官网原文链接。每天北京时间 7 点、12 点、20 点前后更新。</p></section>
${site.ai ? `<section><h2>AI 做了什么</h2>
<p>文章分类、摘要与要点，以及 ${to('featured/index.html', 'AI 精选')}、${to('clusters/index.html', '热点归组')}与日报编排，由 AI 依据公开内容辅助生成。引用政策或办理业务时，以官网原文为准。</p>
<dl><div><dt>重点</dt><dd>影响范围较大、建议优先阅读的内容。</dd></div>
<div><dt>图解</dt><dd>部门以图解形式发布的政策说明。</dd></div>
<div><dt>图片正文</dt><dd>原文以图片形式发布。</dd></div>
<div><dt>扫描件附件</dt><dd>附件为扫描件，内容请查阅官网原件。</dd></div></dl></section>` : ''}
<section><h2>附件</h2>
<p>附件均链接至各部门官网；官网调整后可从原文页查找。</p></section>
<section><h2>订阅</h2>
<p>${feeds(site).map(([feed, label]) => to(feed, label + ' RSS')).join(' · ')}</p></section>
<section><h2>意见反馈</h2>
<p>内容有误、链接失效或希望增加信源，欢迎${externalLink(feedbackUrl, '填写反馈表 ↗')}，无需登录。</p>
<p>请勿在反馈中填写身份证号等个人敏感信息；具体政策与办事问题请咨询发文机关。</p></section>
<section><h2>近期更新</h2>
<dl>${updates.map(([month, text]) => `<div><dt>${month}</dt><dd>${text}</dd></div>`).join('')}</dl></section>
</div>`, { description: '了解本站的内容来源、更新时间、AI 摘要的使用方式、RSS 订阅与问题反馈。' })
}

const paragraphClasses = {
  salutation: 'doc-salutation', body: 'doc-p', attachment_list: 'doc-attachment-list', signature: 'doc-signature', date: 'doc-date',
} as const

function renderBodyBlock(block: BodyBlock, headingId?: string): string {
  switch (block.type) {
    case 'heading': {
      const tag = ({ 2: 'h3', 3: 'h4', 4: 'h5' } as const)[block.level]
      return `<${tag}${headingId ? ` id="${headingId}"` : ''}>${escape(block.text)}</${tag}>`
    }
    case 'paragraph':
      return `<p class="${paragraphClasses[block.role]}">${escape(block.text)}</p>`
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul'
      return `<${tag} class="doc-list">${block.items.map(item => `<li>${escape(item)}</li>`).join('')}</${tag}>`
    }
    case 'blockquote':
      return `<blockquote class="doc-quote">${block.paragraphs.map(text => `<p>${escape(text)}</p>`).join('')}</blockquote>`
    case 'table': {
      let headerRows = 0
      while (block.rows[headerRows]?.cells.every(cell => cell.header)) headerRows++
      if (block.rows.slice(0, headerRows).some((row, i) => row.cells.some(cell => i + (cell.rowspan ?? 1) > headerRows))) {
        headerRows = 0
      }
      const row = ({ cells }: typeof block.rows[number]) => `<tr>${cells.map(cell => {
        const tag = cell.header ? 'th' : 'td'
        const align = cell.align ? ` class="doc-align-${escape(cell.align)}"` : ''
        const span = `${cell.colspan ? ` colspan="${escape(String(cell.colspan))}"` : ''}${cell.rowspan ? ` rowspan="${escape(String(cell.rowspan))}"` : ''}`
        return `<${tag}${span}${align}>${escape(cell.text)}</${tag}>`
      }).join('')}</tr>`
      return `<div class="table-wrap" tabindex="0" role="region" aria-label="官网正文表格"><table class="doc-table">` +
        (block.caption ? `<caption>${escape(block.caption)}</caption>` : '') +
        (headerRows ? `<thead>${block.rows.slice(0, headerRows).map(row).join('')}</thead>` : '') +
        `<tbody>${block.rows.slice(headerRows).map(row).join('')}</tbody></table></div>`
    }
  }
}

function attachmentType(name: string, url: string) {
  const ext = /\.([a-z0-9]+)$/i.exec(name.trim())?.[1] ?? /\.([a-z0-9]+)$/i.exec(new URL(url).pathname)?.[1]
  switch (ext?.toLowerCase()) {
    case 'pdf': return 'PDF'
    case 'doc': case 'docx': case 'wps': return 'DOC'
    case 'xls': case 'xlsx': case 'et': case 'csv': return 'XLS'
    case 'zip': case 'rar': case '7z': return 'ZIP'
    default: return '附件'
  }
}

// 要点多为“主题：内容”，把主题提出来便于扫读。
function keyPoint(text: string) {
  const [, lead, rest] = /^([^：:，。；]{2,16}：)(.+)$/s.exec(text) ?? []
  return lead ? `<b>${escape(lead)}</b>${escape(rest)}` : escape(text)
}

export function detailPage(a: PublicArticle, site: SiteShell, ai?: SiteAi) {
  const path = detailPath(a.id)
  const source = sourcePath(a.sourceId)
  const count = a.attachments.length
  const attachments = count ? `<section id="attachments" class="attachments"><h2>附件</h2>
<ol>${a.attachments.map(f => `<li><span class="file-type">${attachmentType(f.name, f.url)}</span>
<a href="${escape(f.url)}" target="_blank" rel="noopener noreferrer">${escape(f.name)}</a></li>`).join('')}</ol></section>` : ''
  const data = isFeatured(a) ? a.ai : undefined
  const other = ai?.related?.get(a.id)
  const topics = site.topics?.get(a.id)
  const groups = topics ? undefined : ai?.clustersByArticle.get(a.id)
  const relatedArticles = groups ? [...new Map(groups.flatMap(group => group.members)
    .filter(member => member.articleId !== a.id)
    .map(member => [member.articleId, ai!.articles.get(member.articleId)!]))
    .values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt) || right.id - left.id).slice(0, 3) : []
  const relatedSection = topics ? `<section class="article-section related-events"><h2>相关热点</h2>
${topics.map(t => `<a class="event-link" href="${relative(path, 'clusters/index.html')}#${t.id}">${escape(t.title)} →</a>`).join(' · ')}</section>`
    : relatedArticles.length ? `<section class="article-section related-events"><h2>相关热点</h2>
<ol class="references">${relatedArticles.map(article => `<li>${link(path, detailPath(article.id), article.title, ' class="headline"')}<p>${escape(article.sourceShortName)} · ${time(article.publishedAt)} · ${externalLink(article.originalUrl, '原文 ↗')}</p></li>`).join('')}</ol>
${groups!.map(group => link(path, clusterPath(group.id), `${redactContacts(cleanAiText(group.title))} →`, ' class="event-link"')).join(' · ')}</section>` : ''
  const digest = articleSummary(a)
  const points = data?.keyPoints.map(point => aiCopy(a, point)).filter(Boolean) ?? []
  const enrichment = digest || points.length ? `<section class="ai-note"><h2>${isLocal(data?.provider) ? '摘要' : 'AI 摘要'}</h2>
${digest ? `<p class="ai-summary">${escape(digest)}</p>` : ''}
${points.length ? `<ul>${points.map(point => `<li>${keyPoint(point)}</li>`).join('')}</ul>` : ''}</section>` : ''
  const renderFullBody = !(a.readingLimit === 'title_only'
    || (a.readingLimit === 'lottery' && !a.bodyParagraphs?.length)
    || (a.readingLimit === 'personal' && !a.bodyParagraphs?.length)
    || a.readingLimit === 'image' || a.bodyStatus === 'media_only')
  const blocks = renderFullBody ? (a.bodyBlocks?.length ? a.bodyBlocks : paragraphsToBlocks(real(a.bodyParagraphs ?? a.excerptParagraphs))) : []
  const headings = blocks.filter(b => b.type === 'heading')
  const levels = [...new Set(headings.map(h => h.level))].sort()
  // 公文里（一）（二）常被识别成标题，全部列出等于没有目录。
  const outline = [1, 2, 3].map(n => headings.filter(h => levels.slice(0, n).includes(h.level))).find(list => list.length >= 4) ?? []
  const tocItems = outline.length <= 24 ? outline.map((h, i) => ({ id: `sec-${i + 1}`, level: h.level, text: h.text })) : []
  const bodyHtml = blocks.map(block => renderBodyBlock(block, block.type === 'heading' && tocItems.length
    ? tocItems[outline.indexOf(block)]?.id : undefined)).join('')
  const tocHtml = tocItems.length ? `<aside class="detail-toc" aria-label="正文目录"><details class="toc-box" open><summary>目录</summary><nav aria-label="正文目录"><ol class="toc-list">${tocItems.map(h => `<li class="toc-l${h.level}"><a href="#${h.id}">${escape(h.text)}</a></li>`).join('')}</ol></nav></details></aside>` : ''
  const copyAction = `<span class="copy-wrap" hidden><button type="button" class="copy-btn" aria-label="复制标题与链接" data-copy-title="${escape(a.title)}" data-copy-url="${escape(absolute(site.base, path))}">复制</button><span class="copy-status" role="status" aria-live="polite"></span></span>`
  const neighbors = site.sourceNeighbors?.get(a.id)
  const sourcePager = neighbors && (neighbors.prev || neighbors.next)
    ? `<nav class="source-pager" aria-label="同信源相邻动态">${neighbors.prev
      ? `<a class="pager-prev" href="${relative(path, detailPath(neighbors.prev.id))}"><span class="pager-label">← 上一篇</span><span class="pager-title">${escape(neighbors.prev.title)}</span><time datetime="${neighbors.prev.publishedAt}">${neighbors.prev.publishedAt}</time></a>`
      : '<span class="pager-spacer" aria-hidden="true"></span>'}${neighbors.next
      ? `<a class="pager-next" href="${relative(path, detailPath(neighbors.next.id))}"><span class="pager-label">下一篇 →</span><span class="pager-title">${escape(neighbors.next.title)}</span><time datetime="${neighbors.next.publishedAt}">${neighbors.next.publishedAt}</time></a>`
      : ''}</nav>` : ''
  const body = `<article class="detail${tocItems.length ? ' has-toc' : ''}"><div class="detail-nav">
${link(path, source, '← 返回', ' data-back')}
<nav class="crumb" aria-label="当前位置">${link(path, 'index.html', '全部动态')} / ${link(path, source, a.sourceShortName)}</nav></div>
<h1>${escape(a.title)}</h1>
<div class="detail-meta">${dateMark(a.publishedAt, siteYear(site))}${articleClassification(a)}${tagLinks(path, a, site.ai)}${
  !a.readingLimit && !articleSummary(a) && isScannedUnreadable(a) ? '<span class="row-flag is-warn">扫描件附件</span>' : ''}</div>
${copies(site,path,a)}${enrichment}<div class="detail-actions">${externalLink(a.originalUrl, '查看官网原文 ↗', 'primary')}${copyAction}</div>
${tocHtml}${attachments}
${bodyHtml ? `<section class="article-body"><h2 class="sr-only">正文</h2>${bodyHtml}</section>` : ''}
${other ? `<p class="group-links">${other.label} · ${link(path,detailPath(other.article.id),other.article.title)} · ${externalLink(other.article.originalUrl,'查看另一来源原文 ↗')}</p>` : ''}
${relatedSection}${sourcePager}
${data ? sponsorNote('精读') : ''}</article>`
  const found = articleSummary(a) || real(a.bodyParagraphs ?? [])[0] || real(a.excerptParagraphs)[0] || ''
  // 称谓、空行等过短内容不足以描述页面，改用发文信息。
  const description = Array.from(found.replace(/\s+/g, '')).length >= 15 ? found : `${a.sourceName} ${a.publishedAt} 发布：${a.title}`
  const canonical = absolute(site.base, path)
  const jsonLd = [{
    '@context': 'https://schema.org', '@type': 'Article', headline: Array.from(a.title).slice(0, 110).join(''),
    datePublished: a.publishedAt + 'T00:00:00+08:00', inLanguage: 'zh-CN', mainEntityOfPage: canonical, isBasedOn: a.originalUrl,
    author: { '@type': 'GovernmentOrganization', name: a.publisher || a.sourceName },
    publisher: { '@type': 'Organization', name: brandName, logo: { '@type': 'ImageObject', url: absolute(site.base, logoPath) } },
    image: absolute(site.base, 'assets/og-card.png'),
    ...(articleDomainTags(a).length ? { keywords: articleDomainTags(a).join(',') } : {}),
  }, {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: '全部动态', item: absolute(site.base, 'index.html') },
      { '@type': 'ListItem', position: 2, name: a.sourceShortName, item: absolute(site.base, source) },
      { '@type': 'ListItem', position: 3, name: Array.from(a.title).slice(0, 110).join(''), item: canonical },
    ],
  }]
  return layout(path, site, a.title, body, { description, ogType: 'article', jsonLd, publishedTime: a.publishedAt + 'T00:00:00+08:00' })
}

const rfc822 = (date: string) => new Date(date + 'T00:00:00Z').toUTCString().replace('GMT', '+0800')
function channel(base: URL, path: string, title: string, description: string, generatedAt: string, items: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${escape(title)}</title><link>${escape(base.href)}</link>
<atom:link href="${escape(absolute(base, path))}" rel="self" type="application/rss+xml"/>
<description>${escape(description)}</description><language>zh-CN</language>
<lastBuildDate>${new Date(generatedAt).toUTCString()}</lastBuildDate>${items}</channel></rss>\n`
}

type FeedOptions = { path?: string; title?: string; description?: string }
export function rss(articles: PublicArticle[], base: URL, generatedAt: string,
  { path = 'feed.xml', title = brandName, description: about = '住建主管部门政策、通知与建设动态' }: FeedOptions = {}) {
  const items = [...articles].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id).slice(0, 100).map(a => {
    const url = escape(absolute(base, detailPath(a.id)))
    // 原文摘录回退同样须屏蔽敏感联系方式，防止分段手机号或国际化邮箱进入 RSS。
    const paragraphs = a.readingLimit || a.bodyStatus === 'media_only' ? []
      : real(a.excerptParagraphs).filter(p => !hasSensitiveContact(p))
    const rawDigest = a.readingLimit ? '' : articleSummary(a)
    const digest = rawDigest && !hasSensitiveContact(rawDigest) ? rawDigest : ''
    const points = digest ? (a.ai?.keyPoints ?? []).map(point => aiCopy(a, point)).filter(point => point && !hasSensitiveContact(point)) : []
    const safeTitle = hasSensitiveContact(a.title) ? redactContacts(a.title) : a.title
    const description = (digest ? '<p>' + escape(digest) + '</p>' : '')
      + (points.length ? '<ul>' + points.map(point => '<li>' + escape(point) + '</li>').join('') + '</ul>' : '')
      + paragraphs.map(p => '<p>' + escape(p) + '</p>').join('')
      + '<p>' + externalLink(a.originalUrl, '查看官网原文') + '</p>'
      + a.attachments.map(f => '<p>' + externalLink(f.url, hasSensitiveContact(f.name) ? redactContacts(f.name) : f.name) + '</p>').join('')
    const docType = a.decision?.docType ?? a.officialClassification?.docType
    const categories = [a.sourceShortName, ...(docType ? [docType] : []), ...articleDomainTags(a)]
      .map(name => `<category>${escape(name)}</category>`).join('')
    // 发布日来自北京时间日历，RSS 保留其本地日期和时区。
    return `<item><title>${escape(safeTitle)}</title><link>${url}</link><guid isPermaLink="true">${url}</guid>
<pubDate>${rfc822(a.publishedAt)}</pubDate>${categories}<description>${escape(description)}</description></item>`
  }).join('\n')
  return channel(base, path, title, about, generatedAt, items)
}

// 日报频道：每期一条，列出速览与值得关注的文章。
export function dailyRss(issues: PublicDailyBrief[], articles: Map<number, PublicArticle>, base: URL, generatedAt: string) {
  const items = issues.slice(0, 30).map(issue => {
    const url = escape(absolute(base, dailyPath(issue.briefDate)))
    const edition = issue as Partial<Edition>
    const picks = issue.topPicks.flatMap(story => {
      const a = story.articleIds.length === 1 ? articles.get(story.articleIds[0]) : undefined
      const href = a ? absolute(base, detailPath(a.id)) : ''
      const rawTitle = cleanAiText(story.title)
      const safeTitle = !hasSensitiveContact(rawTitle) ? rawTitle
        : a && !hasSensitiveContact(a.title) ? a.title : redactContacts(rawTitle)
      const rawText = cleanAiText(story.summary)
      const text = rawText && !hasSensitiveContact(rawText) ? rawText : ''
      return [`<li>${href ? `<a href="${escape(href)}">${escape(safeTitle)}</a>` : escape(safeTitle)}${text ? '：' + escape(text) : ''}</li>`]
    })
    const rawHead = cleanAiText(issue.headline)
    const safeHead = rawHead && !hasSensitiveContact(rawHead) ? rawHead : `${issue.briefDate} 日报`
    const cleanOverview = issue.overview ? cleanAiText(issue.overview) : ''
    const safeOverview = cleanOverview && !hasSensitiveContact(cleanOverview) ? cleanOverview : ''
    const description = `<p>${escape(safeHead)}</p>`
      + (safeOverview ? `<p>${escape(safeOverview)}</p>` : '')
      + (picks.length ? `<ul>${picks.join('')}</ul>` : '')
    const topics = (edition.topics ?? []).map(([name]) => `<category>${escape(name)}</category>`).join('')
    return `<item><title>${escape('日报 · ' + issue.briefDate)}</title><link>${url}</link><guid isPermaLink="true">${url}</guid>
<pubDate>${rfc822(issue.briefDate)}</pubDate>${topics}<description>${escape(description)}</description></item>`
  }).join('\n')
  return channel(base, 'daily/feed.xml', brandName + ' · 每日日报', '住建主管部门每日发文速览', generatedAt, items)
}
