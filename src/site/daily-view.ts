import type {PublicArticle} from '../contracts/index.js'
import {businessLabel,charterOnly,isIllustrated,isScannedUnreadable,summary as articleDigestSummary,type Edition} from './daily.js'
import {hasSensitiveContact,redactContacts} from './ai.js'
import {detailPath,escape,link,externalLink,layout,sponsorNote,type SiteShell} from './layout.js'
import {articleClassification} from './pages.js'

function stamp(a:PublicArticle) {
  const label=businessLabel(a)
  return label?`<span>${escape(a.sourceShortName)}<span class="sep"> · </span><span class="doc-type">${label}</span></span>`:articleClassification(a)
}
function headline(path:string,a:PublicArticle){
  return charterOnly(a)?externalLink(a.originalUrl,a.title):link(path,detailPath(a.id),a.title)
}
// 只标读者打开原文前需要知道的形态，不标本站的处理状态。
export function statusBadge(a:PublicArticle){
  if(isIllustrated(a))return '图解'
  if(a.readingLimit==='image'||a.bodyStatus==='media_only')return '图片正文'
  return isScannedUnreadable(a)?'扫描件附件':''
}
function entry(path:string,a:PublicArticle,text:string,links:string,attr:string){
  const badge=text?'':statusBadge(a)
  return `<li class="digest-item" ${attr}="${a.id}"><div class="digest-stamp">${stamp(a)}${
    badge?`<span class="digest-badge">${badge}</span>`:''}</div>
    <div><h3>${headline(path,a)}</h3>${text?`<p class="pick-summary">${escape(text)}</p>`:''}<div class="brief-actions">${links}</div></div></li>`
}

export function editionPage(site:SiteShell, path:string, issue:Edition, articles:Map<number,PublicArticle>,
  nav:string, asOf?:string) {
  const {briefDate,total,regions,topics,topPicks,sections,illustratedIds=[]}=issue
  const latestNotice=asOf && asOf>briefDate && path==='daily/index.html'
    ? `<p class="issue-note">${escape(asOf)} 暂无发文</p>` : ''
  function sources(a:PublicArticle){
    const copies=issue.copies.get(a.id)??[a]
    return copies.map(x=>externalLink(x.originalUrl,copies.length>1?x.sourceShortName+' ↗':'原文 ↗')).join('')
  }
  const item=(id:number,summary='')=>{
    const safeSummary=summary&&!hasSensitiveContact(summary)?summary:''
    return entry(path,articles.get(id)!,safeSummary,sources(articles.get(id)!),'data-article')
  }
  const picks=topPicks.map(p=>item(p.articleIds[0],p.summary)).join('')
  const groups=sections.map(g=>`<section class="digest-group"><h2>${g.title}<small>${g.articleIds.length} 篇</small></h2>
    <ul>${g.articleIds.map(id=>item(id,articleDigestSummary(articles.get(id)!))).join('')}</ul></section>`).join('')
  const illustrated=illustratedIds.length
    ? `<section class="digest-group digest-illustrated"><h2>图解政策<small>${illustratedIds.length} 篇</small></h2>
      <ul>${illustratedIds.map(id=>item(id,'')).join('')}</ul></section>` : ''
  const tally=(name:string,rows:[string,number][])=>rows.length?`<p class="digest-tally ${name}">${rows.map(([label,n])=>`<span>${escape(label)} <b>${n}</b></span>`).join('')}</p>`:''
  const safeHeadline=hasSensitiveContact(issue.headline)?redactContacts(issue.headline):issue.headline
  const safeOverview=issue.overview&&!hasSensitiveContact(issue.overview)?issue.overview:''
  const overview=`<section class="issue-summary"><h2 class="sr-only">速览</h2><h3>${escape(safeHeadline)}</h3>
    ${tally('digest-topics',topics)}${tally('digest-regions',regions)}</section>`
  const body=`<article class="daily-reading digest" data-issue="${briefDate}" data-total="${total}">
    <div class="page-heading"><h1>日报</h1>${nav}${latestNotice}</div>
    ${overview}
    ${picks?`<section class="article-section"><h2>值得关注</h2><ol class="pick-list">${picks}</ol></section>`:''}
    ${groups}
    ${illustrated}
    ${sponsorNote('日报')}</article>`
  return layout(path,site,'日报',body,{description:briefDate+' · '+safeHeadline+(safeOverview?'。'+safeOverview:'')})
}
