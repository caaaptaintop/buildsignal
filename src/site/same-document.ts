import {hash} from '../ai/types.js'
import type {PublicArticle} from '../contracts/index.js'
import {sourceIdentity} from './local-sources.js'

// Two reviewed exceptions: distinct PDF entry points, and a trailing publication marker.
const reviewed = new Map([
  ['d7601571b21b8782661cba5025e8b695b0f0c2149b95f0af7f4a434a3d824f4a','8bce05a3cf745674a9a09e14ed0b83162be04fc4e37a7dc7c7adeb1212e32e22'],
  ['aa91e35f3bb27b730a2dee8d9cb12ead48a7225f3e41d7d3f8c11f4ca7724128','a63f7916294f4fcc588ec937ab1638ba8ecd4234a073b120a49bbda8820ddcd9'],
])

export function sameDocuments(articles:PublicArticle[]){
  const groups=new Map<string,PublicArticle[]>(), byId=new Map<number,PublicArticle[]>()
  const exact=new Map<string,PublicArticle>()
  const keyOf=(x:PublicArticle)=>hash([x.title,x.bodyParagraphs,x.bodyBlocks,x.attachments])
  const primaries=new Set<PublicArticle>()
  for(const a of articles){
    const body=a.bodyParagraphs
    if(a.bodyStatus!=='ok'||!body||body.filter(p=>p.trim()!==a.title).join('').replace(/\s/g,'').length<100)continue
    const key=keyOf(a)
    exact.set(sourceIdentity(a),a)
    const rows=groups.get(key)??[]
    rows.push(a)
    groups.set(key,rows)
  }
  for(const [left,right] of reviewed){
    const a=exact.get(left),b=exact.get(right)
    if(!a||!b)continue
    const from=groups.get(keyOf(a)),to=groups.get(keyOf(b))
    if(from&&to&&from!==to){
      to.push(...from)
      groups.delete(keyOf(a))
    }
  }
  // 部委原发与地方原样转发合并：同一份《文件》、标题写明转发、且转发件只有简短按语或正文高度重合。
  const keyFor=new Map<PublicArticle,string>()
  for(const [key,rows] of groups)for(const a of rows)keyFor.set(a,key)
  const join=(a:PublicArticle,b:PublicArticle)=>{
    const ka=keyFor.get(a)??'solo:'+a.id, kb=keyFor.get(b)??'solo:'+b.id
    if(ka===kb)return
    const to=groups.get(ka)??[a], from=groups.get(kb)??[b]
    to.push(...from)
    groups.set(ka,to)
    groups.delete(kb)
    for(const x of to)keyFor.set(x,ka)
  }
  for(const [orig,forwards] of forwardedCopies(articles)){
    primaries.add(orig)
    for(const f of forwards)join(orig,f)
  }
  for(const group of groups.values()){
    if(group.length<2)continue
    // Keep the reviewed Guangxi primary even when the old reading is hidden.
    const primary=exact.get('7daac55be80a41f1403252707bff0ac56685f7618c6dce89fc94924df8463c6c')
    const rank=(a:PublicArticle)=>a===primary?3:a.ai?2:a.decision?1:0
    group.sort((a,b)=>rank(b)-rank(a)||Number(primaries.has(b))-Number(primaries.has(a)))
    for(const a of group)byId.set(a.id,group)
  }
  return byId
}

const day=86_400_000
const plain=(s:string)=>s.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'')
// 规范文件名：标题中的第一个书名号（含嵌套〈〉），去标点后至少 8 字。
function docName(title:string){
  const m=/[《〈]([^《》〈〉]{6,80})[》〉]/.exec(title.normalize('NFKC'))
  const name=m?plain(m[1]):''
  return name.length>=8?name:''
}
const bigrams=(s:string)=>{const out=new Set<string>();for(let i=0;i<s.length-1;i++)out.add(s.slice(i,i+2));return out}
// 源文本 bigram 出现在目标文本中的比例。
function contained(source:string,target:string){
  const x=bigrams(source),y=bigrams(target)
  if(!x.size||!y.size)return 0
  let n=0
  for(const g of x)if(y.has(g))n++
  return n/x.size
}
// 严禁把含独立报送/办理义务、期限、奖补/处罚/考核/金额、本地文号或新增条款的转发件并入部委原发。
const localRequirement = new RegExp([
  '报送|上报|填报|提交|反馈|汇总|申报|备案|核查|抽查|督查|督导|验收|排查|整治|检查|整改|约谈|问责|考核|考评|办理',
  '清单|台账|实施方案|工作方案|实施意见|实施细则|配套措施|通知如下|要求如下|意见如下|明确如下|补充如下|分工|责任单位',
  '(?:\\d{1,2}月\\d{1,2}日|\\d{4}年\\d{1,2}月|\\d+个?工作日|\\d+日内|月底前|年底前|日前|之前|截止|限期|按期|逾期|按时)',
  '补助|补贴|奖补|奖励|资金|经费|拨付|罚款|处罚|取消|扣减|暂扣|吊销|停工|清退|黑名单|失信|\\d+(?:\\.\\d+)?\\s*(?:万?元|亿元|%)',
  '[一-龥]{1,8}[〔\\[（(]\\d{4}[〕\\]）)]\\s*\\d+\\s*号',
  '(?:^|[。；！？\\n\\s])(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|第[一二三四五六七八九十\\d]+[条款项])',
].join('|'))
const pureForward = /(?:现将.{0,80}?转发给?你们|现转发给你们|转发给你们).{0,24}(?:请|望).{0,20}(?:贯彻|参照|遵照|严格)?(?:执行|落实|实施)/
const salutationOrMeta = /^(?:各[一-龥]{1,18}[：:]|特此通知[。.]?|\d{4}年\d{1,2}月\d{1,2}日)$/
const stripOrigRef = (text:string, origName:string) => text.normalize('NFKC').replace(/[《〈]([^《》〈〉]{6,80})[》〉]/g, (m, inner) => plain(inner) === origName ? '' : m)
const attBase = (name:string) => plain(name.replace(/\.[a-z0-9]{2,5}$/i, ''))

function hasAttachmentConflict(orig:PublicArticle, copy:PublicArticle, origName:string){
  if(!copy.attachments.length)return false
  const origSet=new Set(orig.attachments.map(f=>attBase(f.name)).filter(Boolean))
  for(const f of copy.attachments){
    const base=attBase(f.name)
    // 仅接受规范化去后缀文件名精确相等，拒绝含原文件名前缀的本地附加表格/方案。
    if(!base || (!origSet.has(base) && base!==origName))return true
  }
  return false
}

const bodyParagraphsOf=(a:PublicArticle)=>(a.bodyParagraphs??[]).map(p=>p.normalize('NFKC').trim()).filter(p=>p&&p!==a.title.normalize('NFKC').trim())
const sentencesOf=(a:PublicArticle)=>bodyParagraphsOf(a).flatMap(p=>p.split(/[。；！？\n]+/)).map(s=>s.trim()).filter(Boolean)
const bodyText=(a:PublicArticle)=>plain(bodyParagraphsOf(a).join(''))

function isPureCoverForward(copy:PublicArticle, origName:string){
  const raw=bodyParagraphsOf(copy).join('\n')
  const cleaned=stripOrigRef(raw, origName)
  if(plain(cleaned).length>120)return false
  if(!pureForward.test(raw.replace(/\s+/g,'')))return false
  return !localRequirement.test(cleaned)
}

function isNearVerbatimForward(orig:PublicArticle, copy:PublicArticle, origName:string){
  const origPlain=bodyText(orig), copyPlain=bodyText(copy)
  if(origPlain.length<100||copyPlain.length<100)return false
  // 双向相似度同时达标，避免转发件附带大量本地正文或只截录少许原文。
  if(contained(origPlain, copyPlain)<0.75 || contained(copyPlain, origPlain)<0.75)return false
  // 按句比对：即便将地方要求追加在很长的原文同段末尾，新增或改写语句仍须逐句过审。
  const origSentences=new Set(sentencesOf(orig).map(plain).filter(Boolean))
  const added:string[]=[]
  for(const s of sentencesOf(copy)){
    if(salutationOrMeta.test(s))continue
    const ks=plain(s)
    if(!ks||origSentences.has(ks))continue
    const cleaned=stripOrigRef(s, origName)
    if(localRequirement.test(cleaned))return false
    added.push(cleaned)
  }
  return plain(added.join('')).length<=120
}

function forwardedCopies(articles:PublicArticle[]){
  const originals=new Map<string,PublicArticle>()
  for(const a of [...articles].sort((x,y)=>x.publishedAt.localeCompare(y.publishedAt)||x.id-y.id)){
    if(a.sourceId!=='official-mohurd'||a.readingLimit||a.bodyStatus!=='ok'||!/印发|发布|关于/.test(a.title)
      ||/征求意见|解读|转发/.test(a.title))continue
    const name=docName(a.title)
    if(name&&!originals.has(name))originals.set(name,a)
  }
  const out=new Map<PublicArticle,PublicArticle[]>()
  if(!originals.size)return out
  for(const a of articles){
    if(a.sourceId==='official-mohurd'||a.readingLimit||a.bodyStatus!=='ok'||!/转发/.test(a.title)
      ||/落实|实施意见|实施方案|实施细则|征求意见|解读|宣贯|培训|申报|公示|名单/.test(a.title))continue
    const origName=docName(a.title)
    const orig=originals.get(origName)
    if(!orig)continue
    const gap=(Date.parse(a.publishedAt)-Date.parse(orig.publishedAt))/day
    if(gap<0||gap>120)continue
    if(hasAttachmentConflict(orig, a, origName))continue
    if(!isPureCoverForward(a, origName) && !isNearVerbatimForward(orig, a, origName))continue
    out.set(orig,[...(out.get(orig)??[]),a])
  }
  return out
}
export function distinct(items:PublicArticle[],groups:Map<number,PublicArticle[]>){
  const ids=new Set(items.map(a=>a.id))
  return items.filter(a=>{
    const group=groups.get(a.id)
    return !group||group.find(b=>ids.has(b.id))?.id===a.id
  })
}
