import type {PublicArticle,PublicDailyBrief} from '../contracts/index.js'
import {classificationOnly,scannedAttachmentOnly} from '../shared/attachment-policy.js'
import {isRestrictedTitle,readingScope,rosterText,titleClassification} from '../shared/reading-policy.js'
import {serviceKind} from '../shared/public-service.js'
import {articleDomainTags,cleanAiText,hasSensitiveContact} from './ai.js'
import {sourceGroups,type Source} from './layout.js'
import {sameDocuments} from './same-document.js'

// First edition requested for reconstruction. Keep earlier archive URLs and text intact.
export const firstEdition = '2026-12-15'
const sections = ['政策标准','地方动态','项目试点','其他'] as const
const byType = (a:PublicArticle) => a.decision?.docType ?? a.officialClassification?.docType ?? titleClassification(a.title).docType
// A mixed notice can contribute only the public instrument title. No body, list or file link.
export function charterOnly(a:PublicArticle) {
  if(a.readingLimit!=='roster'||a.bodyStatus!=='ok'||!a.sourceName||a.publisher!==a.sourceName||
    sensitive(a.title)||!a.title.startsWith(a.sourceName+'关于印发《'+a.sourceName))return false
  const title=a.title.slice((a.sourceName+'关于印发《').length)
  const instrument=title.slice(a.sourceName.length)
  if(!/^(?:科学技术|科技|专家|学术|技术|标准化)委员会章程(?:[（(]修订[）)])?》的通知$/.test(instrument))return false
  const name=title.split('》')[0]
  const body=(a.bodyParagraphs??[]).join('').replace(/\s/g,'')
  return body.includes('《'+name+'》') && /现(?:予以)?印发/.test(body) &&
    a.attachments.some(f=>f.name.replace(/\.(?:docx?|pdf)$/i,'')===name) &&
    a.attachments.some(f=>/名单|名册/.test(f.name))
}

export function businessLabel(a:PublicArticle) {
  if(charterOnly(a))return '政策法规'
  if(/督察.*整改.*(?:完成|销号|验收).*公示/.test(a.title))return '整改公示'
  if(/规划.*公示/.test(a.title)&&/报请|报批|批复|公示稿|保护规划|空间规划|总体规划|专项规划|发展规划|法定规划/.test(a.title))return '规划公示'
  if(/(?:修订)?印发《[^》]*(?:办法|章程|指导规则)(?:[（(][^》]*[）)])?》/.test(a.title)&&!draft(a))return '政策法规'
}
function draft(a:PublicArticle){
  return /征求意见|征集意见|草案|公示稿|解读|拟发布/.test(a.title) ||
    ['征求意见','官方解读'].includes(a.decision?.docStage??'')
}
const placeholderLine = /(?:本文)?主要内容(?:以官网附件形式发布|详见附件|见附件)|^(?:具体内容)?(?:详见|请见|请查阅)(?:官网)?(?:原文|附件)[。！.!]*$|^(?:附件|附表|附录)\s*[一二三四五六七八九十\d]*[：:、.．]|^请点击.*下载|^https?:\/\/\S+$|^\[隐去\]$/i
const stripFileName = (notes?: string | null) => (notes ?? '').replace(/附件《[^。]*》/g, '附件')

export function hasSubstantiveBody(a: PublicArticle) {
  if (a.bodyStatus !== 'ok' || a.readingLimit === 'image' || a.readingLimit === 'title_only') return false
  const source = a.bodyParagraphs ?? a.excerptParagraphs ?? []
  const titlePlain = a.title.normalize('NFKC').replace(/[\s\p{P}]/gu, '')
  const pubPlain = a.publisher.normalize('NFKC').replace(/[\s\p{P}]/gu, '')
  const lines = source.map(p => p.normalize('NFKC').trim()).filter(p => {
    if (!p || placeholderLine.test(p)) return false
    if (/^(?:各有关单位|各区县|各市|各部门|特此通知|特此公告|请贯彻执行|请遵照执行)[:：。.]*$/.test(p)) return false
    const plain = p.replace(/[\s\p{P}]/gu, '')
    if (!plain || (titlePlain && plain === titlePlain) || (pubPlain && plain === pubPlain)) return false
    if (/^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?$/.test(p.replace(/\s+/g, ''))) return false
    return true
  })
  const totalChars = lines.reduce((sum, p) => sum + Array.from(p.replace(/\s+/g, '')).length, 0)
  return totalChars >= 80
}

export function isScannedUnreadable(a: PublicArticle) {
  return (a.decision?.tierReason ?? '').includes(scannedAttachmentOnly)
    || /扫描件|暂无可提取/.test(a.decision?.tierReason ?? '')
    || (!a.ai?.attachmentUsed && /扫描件|暂无可提取/.test(stripFileName(a.ai?.attachmentNotes)))
}

export function formal(a:PublicArticle) {
  return !draft(a)&&!a.readingLimit&&!/申报|认定公示|评选|培训|宣贯/.test(a.title)&&
    (/(?:发布|批准|印发)(?:[一-龥]{1,15})?标准[《〈]/.test(a.title) ||
     /(?:发布|印发|颁布)[《〈][^》〉]*(?:技术规程|技术标准|管理办法|条例|实施细则|技术规范|发展规划|规划纲要|实施意见|指导意见|行动方案|若干措施|专项规划|工作方案)(?:[（(][^》〉]*[）)])?[》〉]/.test(a.title) ||
     /印发(?:关于)?[一-龥A-Za-z0-9（）()—-]{2,40}(?:发展规划|规划纲要|实施意见|指导意见|行动方案|若干措施|专项规划|工作方案)(?:[（(][^）)]*[）)])?(?:的通知)?$/.test(a.title))
}
const majorPlanNotice = (a: PublicArticle) =>
  businessLabel(a) === '规划公示'
  && /总体规划|专项规划|发展规划|国土空间规划|法定规划/.test(a.title)
  && !/地块|单体项目/.test(a.title)
const isMinistry = (a: PublicArticle) => a.sourceId === 'official-mohurd'
const isConsultationOrInterpretation = (a: PublicArticle) =>
  ['征求意见', '官方解读'].includes(a.decision?.docStage ?? '') || /征求意见|政策解读|官方解读/.test(a.title)
function category(a:PublicArticle) {
  const label=businessLabel(a)
  if(label)return label==='政策法规'?sections[0]:sections[3]
  switch(byType(a)) {
    case '政策法规': case '标准规范': return sections[0]
    case '项目与试点': return sections[2]
    case '行业动态': return a.sourceId==='official-mohurd'?sections[3]:sections[1]
    default: return sections[3]
  }
}
const sensitive = (s: string) => hasSensitiveContact(s)
export function isIllustratedPolicy(a: PublicArticle) {
  return a.readingLimit === 'image'
    && a.decision?.tier === 'L2'
    && !isRestrictedTitle(a.title)
    && !/材料清单|名单|名录|名册|榜单|摇号|中签|轮候|公开招聘|工资分配信息披露|行政处罚决定书|招标代理/.test(a.title)
    && !serviceKind(a.title)
    && !sensitive(a.title)
}
// Only official illustrated releases. Image-only rosters and notices are not 图解.
const illustratedTitle=/图解|一图(?:读懂|看懂|了解|速览|带你)|图读|图说|长图/
export function isIllustrated(a: PublicArticle) {
  if(isIllustratedPolicy(a))return true
  return (a.bodyStatus==='media_only'||a.readingLimit==='image') && illustratedTitle.test(a.title)
    && !isRestrictedTitle(a.title) && !rosterText(a.title) && !serviceKind(a.title) && !sensitive(a.title)
    && !/材料清单|名单|名录|名册|榜单|摇号|中签|轮候|公示/.test(a.title)
}
export function candidate(a:PublicArticle) {
  if(charterOnly(a))return true
  const limit=readingScope(a)
  if(a.readingLimit || limit && limit!=='policy' || a.bodyStatus!=='ok' || serviceKind(a.title) ||
     byType(a)==='公共服务' || a.decision?.tier==='L0' || sensitive(a.title) ||
     /摇号|公开招聘|工资分配信息披露|行政处罚决定书|中标候选人|采购结果|招标代理|考试报名|窗口暂停|证书领取|值班安排|系统维护/.test(a.title)) return false
  // A substantive policy can have a roster appendix. Never copy text from the appendix.
  return !rosterText(a.title) || limit==='policy'
}
export function summary(a:PublicArticle) {
  if(a.readingLimit||a.attachmentUnavailable || a.decision?.tierReason===classificationOnly ||
     !a.ai || (a.decision && a.decision.tier!=='L2'))return ''
  if(!a.ai.attachmentUsed && !hasSubstantiveBody(a))return ''
  const s=cleanAiText(a.ai.summary)
  return sensitive(s) || rosterText(s) ? '' : s
}
function counts(labels:string[]){
  const n=new Map<string,number>()
  for(const k of labels)n.set(k,(n.get(k)??0)+1)
  return [...n].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'zh-CN'))
}
export interface Edition extends PublicDailyBrief {
  total:number
  regions:[string,number][]
  topics:[string,number][]
  duplicates:number
  countedOnly:number
  late:number[]
  copies:Map<number,PublicArticle[]>
  illustratedIds?:number[]
}

// Restrict global groups to one day so forwarded copies collapse even without the original that day.
function dayCopies(eligible:PublicArticle[], documents?:Map<number,PublicArticle[]>){
  if(!documents)return sameDocuments(eligible)
  const ids=new Set(eligible.map(a=>a.id)), out=new Map<number,PublicArticle[]>()
  for(const a of eligible){
    const group=documents.get(a.id)?.filter(b=>ids.has(b.id))
    if(group&&group.length>1)out.set(a.id,group)
  }
  return out
}

export function editions(articles:PublicArticle[], sources:Source[], day:string, start=firstEdition,
  documents?:Map<number,PublicArticle[]>) {
  const region=new Map(sourceGroups(sources).flatMap(([label,items])=>items.map(s=>[s.sourceId,label] as const)))
  const byDay=new Map<string,PublicArticle[]>()
  for(const a of articles){
    if(a.publishedAt<start||a.publishedAt>day)continue
    const rows=byDay.get(a.publishedAt)??[]
    rows.push(a)
    byDay.set(a.publishedAt,rows)
  }
  const output:Edition[]=[]
  for(const [briefDate,all] of byDay){
    const eligible=all.filter(candidate).sort((a,b)=>b.id-a.id)
    const illustratedIds=all.filter(isIllustratedPolicy).sort((a,b)=>b.id-a.id).map(a=>a.id)
    const copies=dayCopies(eligible,documents)
    const ranked=eligible.map(a=>{
      const text=summary(a)
      const value=a.decision?.importanceScore??a.ai?.importanceScore??0
      const important=category(a)==='政策标准'||category(a)==='项目试点'
      const issued=formal(a)
      const ministry=isMinistry(a)
      const substantiveStage=isConsultationOrInterpretation(a)
      const isMajorPlan=majorPlanNotice(a)
      const label=businessLabel(a)
      const excludedNotice=label==='整改公示'||(label==='规划公示'&&!isMajorPlan)
      const individual=/绿色建筑.*标识.*公示/.test(a.title)&&/项目|地块|工程/.test(a.title)
      const priority=!individual&&!a.readingLimit&&!excludedNotice &&
        (issued||isMajorPlan||!!text||a.decision?.tier==='L2'||important&&value>=70)
      const lead=issued?4
        :ministry&&(important||substantiveStage||a.decision?.tier==='L2')?3
        :(isMajorPlan||(substantiveStage&&(a.decision?.tier==='L2'||value>=70)))?3
        :text&&!/组织申报|项目申报/.test(a.title)?2
        :text?1:0
      const weighted=value+(ministry?15:0)+(substantiveStage?8:0)+(isMajorPlan?5:0)
      return {a,text,value,weighted,important,priority,lead}
    }).sort((x,y)=>Number(y.priority)-Number(x.priority)||y.lead-x.lead||y.weighted-x.weighted||
      Number(!!y.text)-Number(!!x.text)||Number(y.important)-Number(x.important)||y.a.id-x.a.id)
    const seen=new Set<number>()
    const unique=ranked.filter(({a})=>{
      if(seen.has(a.id))return false
      for(const item of copies.get(a.id)??[a])seen.add(item.id)
      return true
    })
    // Effective rules and published standards precede applications and drafts.
    // Relax topPicks quota from 8 up to 12 on high-volume days.
    const pickLimit=unique.length>=25?12:8
    const picks=unique.filter(x=>x.priority).slice(0,pickLimit)
    const topPicks=picks.map(({a,text})=>({title:a.title,summary:text,articleIds:[a.id],clusterIds:[]}))
    const rest=unique.filter(x=>!picks.includes(x))
    const groups=sections.map(title=>({title,summary:'',clusterIds:[],
      articleIds:rest.filter(x=>category(x.a)===title).map(x=>x.a.id)})).filter(g=>g.articleIds.length)
    const regions=counts(all.map(a=>region.get(a.sourceId)??'其他地区'))
    const topics=counts(unique.flatMap(({a})=>a.readingLimit?[]:articleDomainTags(a))).slice(0,4)
    const total=all.length,duplicates=eligible.length-unique.length,countedOnly=total-eligible.length-illustratedIds.length
    const headline=total+' 篇发文，来自 '+new Set(all.map(a=>a.sourceId)).size+' 个部门'
    const overview=regions.map(([region,n])=>region+' '+n+' 篇').join('、')
    output.push({briefDate,headline,overview,total,regions,topics,duplicates,countedOnly,copies,
      ...(illustratedIds.length?{illustratedIds}:{}),
      topPicks,sections:groups,sourceArticleIds:unique.map(x=>x.a.id),
      late:all.filter(a=>a.firstSeenDay&&a.firstSeenDay>briefDate).map(a=>a.id).sort((a,b)=>a-b)})
  }
  return output.sort((a,b)=>b.briefDate.localeCompare(a.briefDate))
}
