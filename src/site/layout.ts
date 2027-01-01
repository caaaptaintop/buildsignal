import { posix } from 'node:path'
import type { PublicArticle, SiteDataSnapshot } from '../contracts/index.js'
import { m3Entries } from './ai.js'
import { fontStylesheet } from './styles.js'
import { sponsorAssets } from './sponsor.js'
import { brandChinese, brandEnglish, brandName, faviconPath, logoPath, ogCard } from './brand.js'

export type Source = SiteDataSnapshot['sources'][number]
export type SourceNeighbors = { prev?: PublicArticle; next?: PublicArticle }
export type SiteShell = Pick<SiteDataSnapshot, 'sources' | 'generatedAt'> & { base: URL; ai: boolean; daily?:boolean; asOf?: string; assetVersion?: string; searchVersion?: string; searchDataVersion?: string; documents?: Map<number,PublicArticle[]>; sourceNeighbors?: Map<number, SourceNeighbors>; topics?: Map<number,{id:number;title:string}[]> }

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }

export function escape(value: string): string {
  return value.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '�')
    .replace(/[&<>"']/g, c => entities[c])
}

export const detailPath = (id: number) => `articles/${id}/index.html`
export const listPath = (prefix = '', page = 1) => prefix + (page === 1 ? '' : `page/${page}/`) + 'index.html'
export const dailyPath = (date: string) => listPath(`daily/${date}/`)
export const clusterPath = (id: number) => listPath(`clusters/${id}/`)
export const sourcesPath = 'sources/index.html'
export const aboutPath = 'about/index.html'
export const sourcePath = (sourceId: string) => listPath(`sources/${sourceId}/`)
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')
// Pages 会把 …/index.html 用 308 跳到目录地址，站内链接直接写目录地址，省掉每次点击的一个来回。
export const relative = (from: string, to: string) =>
  escape(encodePath(posix.relative(posix.dirname(from), to)).replace(/(^|\/)index\.html$/, '$1') || './')
export const absolute = (base: URL, path: string) => new URL(encodePath(path).replace(/index\.html$/, ''), base).href

export function link(from: string, to: string, label: string, attributes = '') {
  return `<a href="${relative(from, to)}"${attributes}>${escape(label)}</a>`
}

export function externalLink(url: string, label: string, className = '') {
  return `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer"${className ? ` class="${className}"` : ''}>${escape(label)}</a>`
}

const regions: [string, RegExp][] = [
  ['中央部委', /^official-mohurd$|^住房和城乡建设部$/],
  ['直辖市', /^(北京|天津|上海|重庆)/],
  ['华东', /^(江苏|浙江|安徽|福建|江西|山东|苏州|南京|杭州|宁波|温州|嘉兴|台州|合肥|厦门|青岛)/],
  ['华南', /^(广东|广西|海南|深圳|广州|佛山|珠海)/],
  ['华北', /^(河北|山西|内蒙古|雄安|保定|石家庄|太原|呼和浩特)/],
  ['华中', /^(河南|湖北|湖南|郑州|武汉|长沙)/],
  ['西南西北', /^(四川|贵州|云南|西藏|陕西|甘肃|青海|宁夏|新疆|成都|贵阳|昆明|拉萨|西安|兰州|西宁|银川|乌鲁木齐)/],
  ['东北', /^(辽宁|吉林|黑龙江|沈阳|大连|长春|哈尔滨)/],
]

export function sourceGroups(sources: Source[]) {
  const groups = new Map([...regions.map(([name]) => name), '其他地区'].map(name => [name, [] as Source[]]))
  for (const source of sources) {
    const region = regions.find(([, pattern]) => pattern.test(source.name) || pattern.test(source.sourceId))
    groups.get(region?.[0] ?? '其他地区')!.push(source)
  }
  return [...groups].filter(([, entries]) => entries.length)
}

export const chinaTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
})
// 年份按业务日期取，同一输入重建得到同样的页面。
export const siteYear = (site: Pick<SiteShell, 'asOf' | 'generatedAt'>) =>
  Number((site.asOf ?? chinaTime.format(new Date(site.generatedAt))).slice(0, 4))
// 只有首页与最新日报随每次构建更新，其余页面不写构建时间。
const stamped = new Set(['index.html', 'daily/index.html'])

export function feeds(site: Pick<SiteShell, 'ai' | 'daily'>): [string, string][] {
  return [['feed.xml', '全部动态'], ...(site.ai ? [['featured/feed.xml', 'AI 精选']] as [string, string][] : []),
    ...(site.daily ? [['daily/feed.xml', '每日日报']] as [string, string][] : [])]
}

function sponsorButton(label: string, className = 'sponsor-link') {
  if (!sponsorAssets.size) return ''
  return `<button type="button" class="${className}" data-sponsor-open aria-haspopup="dialog" aria-controls="sponsor-dialog">${escape(label)}</button>`
}

export function sponsorNote(kind: '精读' | '日报') {
  if (!sponsorAssets.size) return ''
  return `<p class="sponsor-note">如果这份${kind}帮到了你，欢迎${sponsorButton('请我喝杯咖啡')}。</p>`
}

function sponsorDialog(path: string) {
  if (!sponsorAssets.size) return ''
  const codes = [...sponsorAssets].map(([image, { label }]) => `<figure>
<img data-src="${relative(path, image)}" width="512" height="512" alt="${label}二维码">
<figcaption>${label}</figcaption></figure>`).join('')
  return `<dialog id="sponsor-dialog" class="sponsor-dialog" aria-labelledby="sponsor-title" aria-describedby="sponsor-desc">
<form method="dialog"><button class="sponsor-close" type="submit" aria-label="关闭赞赏弹窗" autofocus>×</button></form>
<div class="sponsor-card">${codes}<div><h2 id="sponsor-title"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.5 4.2 12.7a5 5 0 0 1 7.1-7.1l.7.7.7-.7a5 5 0 0 1 7.1 7.1Z"/></svg>请我喝杯咖啡</h2>
<p id="sponsor-desc">如果 BuildSignal 帮到了你，欢迎扫码赞赏，支持持续更新。</p></div></div>
</dialog>`
}

function rssDialog(path: string, site: SiteShell) {
  const rows = feeds(site).map(([feed, label], i) => {
    const url = escape(absolute(site.base, feed))
    return `<li><span class="rss-name">${label}</span><input type="text" readonly value="${url}" aria-label="${label} RSS 订阅地址"${i ? '' : ' autofocus'}>
<div class="rss-actions"><span class="copy-wrap" hidden><button type="button" class="copy-btn" data-copy-url="${url}">复制地址</button><span class="copy-status" role="status" aria-live="polite"></span></span>${link(path, feed, '查看源文件')}</div></li>`
  }).join('')
  return `<dialog id="rss-dialog" class="sponsor-dialog" aria-labelledby="rss-title" aria-describedby="rss-desc">
<form method="dialog"><button class="sponsor-close" type="submit" aria-label="关闭订阅弹窗">×</button></form>
<h2 id="rss-title">RSS 订阅</h2>
<p id="rss-desc">复制频道地址，粘贴到 RSS 阅读器（如 Folo、Inoreader、Reeder）即可订阅。</p>
<ul class="rss-feeds">${rows}</ul>
</dialog>`
}

type PageOptions = { search?: boolean; description?: string; ogType?: 'website' | 'article'; noindex?: boolean;
  jsonLd?: object[]; publishedTime?: string }

function metaDescription(text: string) {
  const chars = Array.from(text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim())
  return chars.length > 140 ? chars.slice(0, 139).join('').trimEnd() + '…' : chars.join('')
}

export function layout(path: string, site: SiteShell, title: string, body: string,
  { search = false, description = '', ogType = 'website', noindex = false, jsonLd = [], publishedTime }: PageOptions = {}) {
  const { base, sources, ai, generatedAt } = site
  const section = path.split('/')[0]
  const active = (route: string) => {
    if (route === 'index.html') return /^(?:index\.html|page|articles)$/.test(section)
    return route.startsWith(section + '/')
  }
  // 详情页可能来自任一栏目，只保留高亮，不声明所在位置。
  const navLink = (route: string, label: string) => link(path, route, label,
    active(route) ? ` class="active"${path === route ? ' aria-current="page"' : section === 'articles' ? '' : ' aria-current="location"'}` : '')
  const nav = Object.entries({ 'index.html': '全部动态', ...(ai ? m3Entries : site.daily ? {'daily/index.html':'日报'} : {}) })
    .map(([route, label]) => navLink(route, label)).join('')
  const panel = sourceGroups(sources).map(([name, entries]) => `<section><h2>${name}</h2><ul>${entries.map(s =>
    `<li>${link(path, sourcePath(s.sourceId), s.shortName)}</li>`).join('')}</ul></section>`).join('')
  const root = relative(path, 'index.html')
  const assetVersion = site.assetVersion ? '?v=' + encodeURIComponent(site.assetVersion) : ''
  const canonical = escape(absolute(base, path))
  const shareTitle = escape(path === 'index.html' ? brandName : title.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim())
  const shareDescription = escape(metaDescription(description) || '汇聚住建主管部门公开的政策、标准规范与建设动态。')
  const shareImage = escape(absolute(base, ogCard.path))
  const structured = path === 'index.html' ? [{ '@context': 'https://schema.org', '@type': 'WebSite', name: brandName,
    url: base.href, inLanguage: 'zh-CN', potentialAction: { '@type': 'SearchAction',
      target: absolute(base, 'search/index.html') + '?q={search_term_string}', 'query-input': 'required name=search_term_string' } }, ...jsonLd] : jsonLd
  const ld = structured.map(data => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>\n`).join('')
  const alternates = feeds(site).map(([feed, label]) =>
    `<link rel="alternate" type="application/rss+xml" title="${feed === 'feed.xml' ? brandName : brandName + ' · ' + label}" href="${relative(path, feed)}">`).join('\n')
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · ${brandName}</title>
<link rel="canonical" href="${canonical}">${noindex ? '\n<meta name="robots" content="noindex">' : ''}
<script data-theme-init>try{const t=localStorage.getItem('theme');if(t==='dark'||t==='light')document.documentElement.dataset.theme=t}catch{}</script>
<meta name="description" content="${shareDescription}">
<meta property="og:site_name" content="${brandName}">
<meta property="og:type" content="${ogType}">
<meta property="og:title" content="${shareTitle}">
<meta property="og:description" content="${shareDescription}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${shareImage}">
<meta property="og:image:width" content="${ogCard.width}">
<meta property="og:image:height" content="${ogCard.height}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${shareTitle}">
<meta name="twitter:description" content="${shareDescription}">
<meta name="twitter:image" content="${shareImage}">${publishedTime ? `\n<meta property="article:published_time" content="${escape(publishedTime)}">` : ''}
${alternates}
${ld}<link rel="icon" type="image/svg+xml" href="${relative(path, faviconPath)}">
<link rel="preconnect" href="https://cdn.jsdmirror.com" crossorigin>
<link rel="preload" as="style" href="${fontStylesheet}" onload="this.onload=null;this.rel='stylesheet'">
<noscript><link rel="stylesheet" href="${fontStylesheet}"></noscript>
<link rel="stylesheet" href="${relative(path, 'assets/style.css')}${assetVersion}">
<script defer src="${relative(path, 'assets/site.js')}${assetVersion}"></script>
<script type="speculationrules">{"prefetch":[{"where":{"and":[{"href_matches":"/*"},{"selector_matches":"a[href$='.html'], a[href$='/']"},{"not":{"selector_matches":"a[rel~='nofollow']"}},{"not":{"href_matches":"/*feed.xml"}},{"not":{"href_matches":"/assets/*"}}]},"eagerness":"moderate"}]}</script>
${search ? `<script defer src="${relative(path, 'assets/search.js')}${site.searchVersion ? '?v=' + encodeURIComponent(site.searchVersion) : ''}" data-search-data="${relative(path, 'assets/search-data.js')}${site.searchDataVersion ? '?v=' + encodeURIComponent(site.searchDataVersion) : ''}"></script>` : ''}</head>
<body data-root="${root}"><a class="skip" href="#main">跳至主要内容</a>
<header class="site-header"><div class="wrap mast">
<a class="brand" href="${relative(path, 'index.html')}" aria-label="${brandName}"><img src="${relative(path, logoPath)}" width="24" height="24" alt=""><span hidden>${brandChinese}</span> <span class="brand-en" lang="en">${brandEnglish}</span></a>
<nav class="main-nav" aria-label="主导航">${nav}<div class="source-nav">${navLink(sourcesPath, '部门信源')}
<button type="button" id="source-toggle" aria-label="展开部门信源" aria-controls="source-panel" aria-expanded="false">▾</button></div></nav>
<div class="mast-tools">
<button type="button" id="search-toggle" aria-label="展开全站搜索" aria-controls="site-search" aria-expanded="false"><span class="search-icon" aria-hidden="true"></span></button>
<form class="mast-search" id="site-search" role="search" action="${root}search/"><input type="search" name="q" aria-label="全站搜索" placeholder="全站搜索" autocomplete="off"><kbd aria-hidden="true">/</kbd><button type="button" class="mast-search-close" aria-label="关闭搜索">×</button></form>
${link(path, 'feed.xml', 'RSS', ' class="rss-link" aria-label="RSS 订阅" data-rss-open')}
${sponsorButton('赞赏', 'sponsor-mast')}
<button type="button" id="theme-toggle" aria-label="暗色模式" aria-pressed="false" title="切换暗色模式"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.8a6.2 6.2 0 0 1 0 12.4Z" fill="currentColor"/></svg></button>
</div>
<div class="source-panel" id="source-panel" hidden>${panel}</div>
</div></header>
<main class="wrap" id="main" tabindex="-1">${body}</main>
<footer class="site-footer"><div class="wrap"><span>${brandName}${stamped.has(path) ? ` · 更新于 <time datetime="${escape(generatedAt)}">${chinaTime.format(new Date(generatedAt))}</time>` : ''}</span>
<span class="footer-note"><span class="footer-links">${link(path, sourcesPath, sources.length + ' 个部门信源')} · ${link(path, 'feed.xml', 'RSS 订阅', ' data-rss-open')}${sponsorAssets.size ? ' · ' + sponsorButton('请我喝杯咖啡') : ''} · ${link(path, aboutPath, '关于本站')}</span></span></div></footer>
${sponsorDialog(path)}
${rssDialog(path, site)}
<button type="button" id="back-to-top" class="back-to-top" aria-label="回到顶部" hidden><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg></button>
</body></html>\n`
}

export function notFoundPage(site: SiteShell) {
  // 404 会出现在任意层级，相对地址须改成根地址。
  return layout('404.html', site, '页面不存在', `<h1>页面不存在</h1>
<p>${link('404.html', 'index.html', '返回全部动态')} · ${link('404.html', 'search/index.html', '站内检索')}</p>`)
    .replace(/<link rel="canonical"[^>]*>/, '<meta name="robots" content="noindex">')
    .replace(/((?:href|src|action|data-src|data-root|data-search-data)=")(?![a-z]+:|[#/])(?:\.\/)?/g, `$1${escape(site.base.pathname)}`)
}
