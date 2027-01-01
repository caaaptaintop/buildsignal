import {classifyService,procedure,serviceHousing,serviceKind} from './public-service.js'
import {hash} from '../ai/types.js'
import type {PublicArticle,DocType,DomainTag,AttachmentLink} from '../contracts/index.js'
import {classificationOnly} from './attachment-policy.js'

type Input={title:string;bodyParagraphs?:string[];bodyStatus?:string;body_status?:string;attachments?:AttachmentLink[];decision?:{provider:string};ai?:{provider:string};readingLimit?:string}
export type Limit='image'|'personal'|'roster'|'lottery'|'title_only'
const image=/一张图读懂|图文解读|图说|图读|图览|读图解读|图片解读|图示解读|漫画解读|一图(?:读懂|看懂|速览|了解|掌握|看清|看|解读)|图解|图说政策|政策长图|长图解读|看图读|扫描(?:件|版|图片正文)|^(?:海报|长图|漫画)[丨|:：｜]/u
const personal=/(?:个人|人员|人选|专家|学员|考生|干部|选手|人才|代表|职工|建造师|建筑师|工程师|工匠|组成人员|十佳环卫人|裁判|获奖者|毕业生|考核对象|个人会员|家庭|申请人|住户|业主|成员|参加者|学生|个人资格|负责人)[^，。；、]{0,7}(?:名单|名册|花名册|名录|人选公示)|(?:拟聘|拟录|拟任|录用|任免|任前|拟晋升|拟入库专家|表彰个人|拟推荐人选|合格人员|取消注册).{0,25}(?:公示|公告|通知|名单|通报)|(?:建造师|建筑师|工程师|监理师|造价师|估价师|从业人员|安管人员|执业人员).{0,24}(?:初始注册|延续注册|变更注册|增项注册|注销注册|注册结果|注册审查|注册审批|注册核准|注册公示|注册公告|注册合格|不予注册)|(?:公布|公示|核准).{0,38}(?:建造师|建筑师|工程师|估价师).{0,12}注册|等[一二三四五六七八九十百千0-9]+(?:名|人)(?:同志|人员|通过|获|拟|的|注册|任职)|花名册/
const peopleTable=/姓\s*名[\s|｜:：]*(?:性别|身份证号|证件号|工作单位|所在单位|注册编号|专业|准考证|序号|资格证|职称|聘用单位|企业名称)|(?:序号|准考证号|注册编号)[\s|｜]*姓\s*名|[1-9]\d{5}(?:19|20)\d{9}[0-9Xx]/
const list=/名单|名录|名册|榜单|入围结果|中标候选人|中标结果|获奖项目|项目库清单|项目清单|企业清单|单位清单|产品清单|试点清单|案例清单|专家库成员|推荐目录|推广应用.{0,12}目录|建材采信目录|入库公示/
const result=/(?:评选|审核|评审|评定|核准|审批|遴选|评标|认定|立项|验收|备案|抽查|检查|评估|审查|评价|评优|考核|选聘|选取|评比|审定|评议|摇号|抽签|公示|资质核查)(?:合格|通过|不合格)?(?:结果|意见|结论).{0,14}(?:公示|公告|通知|通告|公布|通报|名单|$)|(?:认定|通过|获得|授予|核准|符合).{0,35}(?:星级绿色建筑|绿色建筑标识|装配式建筑|企业资质|安全生产许可|建设工程质量检测机构|设计资质|施工资质|工程勘察资质)|(?:项目|工程|企业|单位|机构|资质|资格|标识|案例|试点|产品|示范区|小区|供应商|场景|候选人|奖补资金|评选|工法|评审|补助资金|专班|补贴|资金分配|申请事项|推荐对象|获奖|许可|审批|核准|认定|拟命名|预评价).{0,14}(?:的公示|予以公示|公示$|公示公告)|(?:公布|公示|发布|下达|确定|认定|批准|命名|授予|核准|入选|评定|通报).{0,45}(?:示范工程|试点|示范项目|标识项目|科技计划项目|科研项目|科技项目|项目计划|立项项目|计划项目|试点项目|奖补项目|补助项目|工法|典型案例|优秀案例|创新案例|应用场景|创新平台|示范基地|试点企业|认定项目|推广应用项目|示范城市|获奖|培育企业|资质证书|许可决定|企业资质|合格项目|评审合格|审批事项|资质申请|资质审查|装配式建筑项目)(?:[（(].{0,15}[）)])?(?:的通知|的公告|的通告|$)|第.{1,10}批.{0,32}(?:绿色建筑标识|建设工程企业|安全生产许可证|资质|许可审批|审批决定|审查意见|行政许可|企业核准|专业承包|检测机构|工程勘察设计|示范项目|试点|项目认定|资质申请|技术应用工程|公示|许可结果)/
const policy=/办法|规划|改革经验|行动计划|申报工作|开展|组织|征集|工作通知|管理要求|细则|规定|制度改革|管理的通知|实施意见|工作方案|实施方案|改革措施|调整政策|补充措施|工作指引|指导规则|配售通告|推行|关于做好|关于召开|指导意见|行动方案|若干措施|管理通知|管理制度|工作规程|操作指引|实施规则|管理工作|政策解读|政策措施|工作要求|关于进一步加强|关于加强|关于规范|关于完善|申报指南|管理条例|技术标准/
const appendix=/^(?:附件|附表|附录|附[：:]|\d+[.、．]).{0,28}(?:名单|名册|名录|人员表|花名册|清单)|^(?:附件|附表|附录)\s*[一二三四五六七八九十\d]*[：:、.．\s]*$/
const compact=(t:string)=>t.normalize('NFKC').replace(/\s+/gu,'')
const headerPersonalCol=/姓\s*名|身份证(?:号码|号)?|证件(?:号码|号)|注册(?:编号|证号|号)|准考证(?:号码|号)|资格证(?:编号|号)|主要完成人|法定代表人|法人代表/
const headerAllCol=/安全生产许可证号|统一社会信用代码|中标候选人|法定代表人|主要完成人|企业名称|单位名称|申报单位|实施单位|完成单位|申报企业|项目名称|工程名称|机构名称|中标单位|中标金额|成交金额|投标报价|安许证号|许可证号|资质等级|资质类别|证书编号|信用代码|工作单位|所在单位|聘用单位|联系电话|注册编号|注册证号|准考证号|资格证号|身份证号|所在地区|评审结果|审查意见|核准结果|公示结果|法人代表|中标人|候选人|中标价|身份证|证件号|手机号|准考证|资格证|注册号|联系人|负责人|所在地|序号|编号|姓名|性别|电话|职称|专业|地市|地区|得分|排名|备注|单位|企业|项目|名称/g
const rosterHeadingPattern=/^(?:[一二三四五六七八九十\d]+[、.．]?\s*)?(?:附件|附表|附录)?[\s\d一二三四五六七八九十、.．:：]*.*(?:名单|名册|花名册|榜单|一览表|明细表|汇总表|公示表|人员表)(?:[（(][^）)]{0,16}[）)])?[：:、，,\s]*$/
function classifyTableHeaderLine(rawLine:string):'personal'|'roster'|null{
 const trimmed=rawLine.trim()
 if(!trimmed||trimmed.length>120||/[。！？]/.test(trimmed))return null
 const s=compact(trimmed).replace(/[（(][^）)]{1,8}[）)]/g,'')
 const stripped=s.replace(/[|｜,;，；:：/"“”'‘’]/g,'')
 if(stripped.length<4)return null
 const matches=[...stripped.matchAll(headerAllCol)]
 const unique=new Set(matches.map(m=>m[0]))
 if(unique.size<2)return null
 const matchedChars=matches.reduce((sum,m)=>sum+m[0].length,0)
 if(matchedChars/stripped.length<0.65&&stripped.length-matchedChars>6)return null
 return headerPersonalCol.test(stripped)?'personal':'roster'
}
function tableHeader(text:string){
 if(peopleTable.test(text)||/(?:^|[\n,，;；|\t])\s*["“]?姓\s*名["”]?\s*[,，;；|\t]\s*["“]?(?:单位|性别|身份证|电话|手机号|工作单位|所在单位|证件|专业|职称|注册号|准考证)/m.test(text))return true
 return text.split(/\r?\n/).some(line=>classifyTableHeaderLine(line)==='personal')
}
function hasRosterTableHeader(text:string){
 if(rosterTableHeader.test(text))return true
 return text.split(/\r?\n/).some(line=>classifyTableHeaderLine(line)!==null)
}
function isRosterHeadingLine(rawLine:string){
 const trimmed=rawLine.trim()
 if(!trimmed||trimmed.length>60||/[。！？]/.test(trimmed))return false
 return rosterHeadingPattern.test(compact(trimmed))
}
export function rosterText(t:string){
 const s=compact(t)
 if(tableHeader(t)||hasRosterTableHeader(t)||personal.test(s))return true
 const sanitized=s.replace(/引用标准名录|分类管理名录|环境影响评价分类管理名录|法规名录|标准名录|技术名录|行业名录|建立.{0,12}(?:清单|名录|目录)(?:管理)?(?:制度|机制)|纳入.{0,10}(?:清单|名录|目录)(?:管理|库)/g,'')
 if(!list.test(sanitized))return false
 const lines=t.split(/\r?\n/).map(x=>compact(x)).filter(Boolean)
 const rosterHeading=/^(?:附件|附表|附录)?[\s\d一二三四五六七八九十、.]*.*(?:名单|名册|花名册|榜单|汇总表|公示表|明细表)(?:[（(][^）)]{0,16}[）)])?(?:[:：]?)$|^(?:序号|编号)[\s|｜,\t]*(?:企业|单位|项目|机构)?名?称/
 const hasRosterHeading=lines.some(x=>x.length<=60&&rosterHeading.test(x))
 const hasStrongListWord=/名单|名册|花名册|榜单|中标候选人|中标结果|获奖项目|入围结果|入库公示/.test(sanitized)
 const longNormativePolicy=s.length>=600&&!hasStrongListWord&&/(?:第[一二三四五六七八九十\d]+[条款章]|总则|术语|基本规定|应当|必须|不得|适用范围)/.test(s)&&!hasRosterHeading
 return !longNormativePolicy
}
const rosterTableHeader=/(?:^|[\n,，;；|\t|｜])\s*["“]?(?:序号|编号|企业名称|单位名称|申报单位|实施单位|完成单位|项目名称|中标单位|中标人|候选人|申报企业|机构名称|主要完成人|联系人|安许证号|注册编号|法定代表人)["”]?\s*[,，;；|\t|｜]\s*["“]?(?:企业名称|单位名称|申报单位|实施单位|项目名称|法定代表人|资质等级|证书编号|姓名|身份证|电话|手机号|中标金额|得分|排名|所在地区|中标单位|安许证号|注册编号)/m
const personalPrivacy=/(?:身份证号?|证件号|手机号码?|个人电话|家庭住址)|[1-9]\d{5}(?:19|20)\d{9}[0-9Xx]|(?<!\d)1[3-9]\d{9}(?!\d)/
const catalogPromotionTitle=/(?:推广|应用|推荐|新技术|四新|绿色建材|智能建造|建筑节能).{0,14}(?:目录|技术清单|产品目录)|(?:典型案例|优秀案例|创新案例|推广案例|示范案例|新技术|四新技术).{0,16}(?:推广|应用|管理|实施|宣传|复制)/
const catalogPromotionBlocked=/名单|名册|花名册|中标|成交|资质|安全生产许可|安许|注册|执业|评审结果|遴选结果|评标|候选人|入围|获奖|表彰|拟入选|公示|公租房|摇号/
const hardResultOrRosterTitle=/名单|名册|花名册|中标结果|成交结果|中标候选人|评标结果|安全生产许可证|企业资质|资质审查|入围结果|获奖名单|表彰名单|拟入选名单|候选人公示|核准名单/
function isCatalogPromotionNotice(t:string,lines:string[],core:string){
 if(!catalogPromotionTitle.test(t)||catalogPromotionBlocked.test(t)||personal.test(t)||personalExtra.test(t))return false
 const body=lines.join('\n'),b=compact(body)
 if(tableHeader(body)||hasRosterTableHeader(body)||personal.test(b)||personalPrivacy.test(body))return false
 if(lines.some(p=>isRosterHeadingLine(p)||/^(?:[一二三四五六七八九十\d]+[、.．]?\s*)?主要完成人/.test(p.trim())))return false
 return core.length>=120
  &&/(?:应当|必须|不得|严格落实|优先采用|限制使用|禁止使用|动态调整|监督检查|考核|报送|组织实施|实行|执行|规定|第.{1,5}条)/.test(core)
  &&/(?:技术|标准|质量|安全|工程|项目|设计|施工|应用|推广|案例|材料|工艺|装备)/.test(core)
}
// Use the actual decision and operative clauses, not the number of buildings, applicants or annex rows.
function substantiveNotice(t:string,lines:string[]){
 const b=compact(lines.join(''))
 if(/等(?:[2-9]|\d{2,}|[二两三四五六七八九十百]+)个项目|等项目.{0,16}标识|拟调出.{0,50}项目/.test(b)&&/绿色建筑标识|项目的公示/.test(t))return false
 if(!/名单|第.{1,6}批/.test(t)&&/绿色建筑.{0,6}标识|绿色建筑评价标识/.test(t)&&
    /该项目(?:符合|满足)|现对“[^”]+”项目予以公示|认定[^，。]{1,70}项目[^，。]{0,30}获得.{0,6}绿色建筑标识/.test(b))return true
 if(/认定.{1,65}项目为装配式建筑/.test(t)&&/现认定[^、，。]{1,65}项目为装配式建筑/.test(b))return true
 if(/供应商遴选结果/.test(t)&&/确定[^，。]{1,55}为第一中选候选人/.test(b)&&/中选信息/.test(b)&&!/第二中选|中选供应商.{0,3}[2-9]家/.test(b))return true
 if(/示范项目绩效评价结果/.test(t)&&b.match(/“[^”]+”通过[^，。]{0,24}绩效评价/g)?.length===1&&!/等.{1,5}个项目/.test(b))return true
 if(/科学技术奖拟提名项目/.test(t)&&/项目简介/.test(b)&&/主要完成人/.test(b)&&/成果|知识产权/.test(b))return true
 const core=compact(policyBody(lines).join(''))
 if(core.length<80)return false
 return isCatalogPromotionNotice(t,lines,core)||
  /科技创新平台/.test(t)&&/建设情况报告/.test(core)&&/绩效评价/.test(core)||
  /试点项目/.test(t)&&(/试点期间.{1,90}对接/.test(core)&&/跟踪|试点资格/.test(core)||
    /严格落实/.test(core)&&/总结报告|技术措施/.test(core)&&/报送|实施路径|监督指导/.test(core))||
  /示范工程/.test(t)&&/执行单位应/.test(core)&&/验收申请/.test(core)&&/验收证书/.test(core)||
  /项目榜单/.test(t)&&/揭榜要求/.test(core)&&/揭榜流程/.test(core)||
  /人工智能应用场景/.test(t)&&/实施方案/.test(core)&&/调度会/.test(core)&&/评估/.test(core)||
  /公开征求.{0,45}案例清单/.test(t)&&/材料内容和要求/.test(core)&&/请于.{0,25}前/.test(core)||
  /揭榜挂帅/.test(t)&&/攻关/.test(core)&&/测评/.test(core)||
  /专项检查结果/.test(t)&&/处理意见/.test(core)&&/整改落实制度/.test(core)||
  /科技项目/.test(t)&&(/研发队伍/.test(core)&&/周期管理/.test(core)&&/报送要求/.test(core)||
    /颁发结题证书/.test(core)&&/修订周期/.test(core)&&/逾期/.test(core))
}
const materialSeries=/发布绿色建材产品采集信息/
const greenBatch=/二星级绿色建筑标识项目\(第.{1,6}批\)的公告/
export function titleSupplement(t:string){
 return !!serviceKind(t)||/科学技术奖拟提名项目|印发.{1,15}智能建造技术清单|撤销.{0,40}科学技术计划项目|推荐市级建筑工业化专家/.test(t)
}
const restrictedPrimary = /(?:企业|单位|项目|机构|获奖|合格|入选).{0,8}一览表|(?:中标|成交)(?:\(成交\))?结果公告|结果公示$|入选项目|新工艺的公示|推广目录|材料应用目录|项目库名单|项目表的公示/
const restrictedDecision = /(?:拟入库|拟聘用|入围项目|第.{1,7}批.{0,15}许可|项目的公示|拟推荐.{0,20}公示|[评认]定.{0,18}公示|拟认定|公布.{0,70}(?:绿色建筑评价标识|项目验收|复审结果|立项计划|获奖单位|首批试点)|评优结果|通过评审|中标公告|成交公告|资格审查公示)/
const personalExtra = /人选(?:的)?公示|考试成绩公示|考核成绩的通知|笔试成绩公示|拟聘|拟录用|注册人员名单|表彰.{0,20}个人|获奖人员|考试合格名单|公租房.{0,12}(?:配租|中签|轮候).{0,6}(?:公示|名单)/
export function isRestrictedTitle(title:string){
 const t=compact(title)
 if(serviceKind(t)==='lottery')return true
 if(personal.test(t)||personalExtra.test(t))return true
 if(materialSeries.test(t)||greenBatch.test(t)||/终止部分.{0,16}工程建设地方标准项目计划/.test(t))return true
 return list.test(t)||result.test(t)||restrictedPrimary.test(t)||restrictedDecision.test(t)
}
export function titleOnlyImageEligible(a:Input){
 return readingScope(a)==='image'&&!isRestrictedTitle(a.title)
}
export function readingScope(a:Input){
 if(a.readingLimit==='title_only')return 'title_only'
 const t=compact(a.title), lines=a.bodyParagraphs??[],body=lines.join('\n'),files=(a.attachments??[]).map(x=>x.name).join('\n')
 if(a.body_status==='media_only'||a.bodyStatus==='media_only'||a.readingLimit==='image'||/ocr/i.test(a.ai?.provider??'')||/ocr/i.test(a.decision?.provider??'')||image.test(t)||/^(?:图片|扫描件|长图|图解)正文|^请(?:查看|见)(?:下图|图片)/.test(body)||(body.trim().length<80&&/扫描件|扫描版|图解|政策长图|\.(?:jpg|png|jpeg|webp)$/i.test(files))||(!body.trim()&&/\.(?:jpg|jpeg|png|webp)(?:$|\n)/i.test(files)))return 'image'
 const service=serviceKind(t)
 if(a.readingLimit==='lottery'||service==='lottery')return 'lottery'
 if(service&&/名单|名册|中签明细|选房顺序表|申请人信息/.test(files))return 'personal'
 if(a.readingLimit==='personal'||personal.test(t)||personalExtra.test(t))return 'personal'
 if(a.readingLimit==='roster')return 'roster'
 // A notice asking objectors to identify themselves is not itself a personnel roster.
 const people=personal.test(files)||lines.some(p=>/^(?:姓名|成员名单|人员名单|专家名单|拟聘人员|获奖人员|花名册)[:：]?$/.test(p.trim()))||tableHeader(body)&&!/(?:工作会议|召开|报名表|申报工作|培训班)/.test(t)||lines.some(p=>personal.test(p)&&p.length<70)
 if(people&&!/(?:成交|中标)结果公告|中标\(成交\)结果公告|施工许可证办理情况公示/.test(t))return 'personal'
 const hasTable=hasRosterTableHeader(body)
 if(hasTable&&!/(?:工作会议|召开|报名表|申报工作|培训班)/.test(t))return 'roster'
 if(hardResultOrRosterTitle.test(t))return 'roster'
 if(!people&&!tableHeader(body)&&!hasTable&&substantiveNotice(t,lines))return 'policy'
 if(!people&&(materialSeries.test(t)||greenBatch.test(t)&&/等\d+个项目/.test(compact(body))||/终止部分.{0,16}工程建设地方标准项目计划/.test(t)))return 'roster'
 const attachment=people||tableHeader(body)||hasTable||list.test(files)||result.test(files)||lines.some(p=>list.test(p)&&p.length<90)
 const primary=restrictedPrimary.test(t)||/现将.{0,32}典型案例予以公布/.test(body)||list.test(t)||result.test(t)||restrictedDecision.test(t)
 const independent=(!/现将.{0,32}典型案例予以公布/.test(body))&&(policy.test(t)||(!primary&&/印发|通知|通告|意见|方案|实施|管理/.test(t)&&body.length>=600))&&!/(?:公布|公示|发布|印发).{0,48}(?:名单|名册|名录)(?:的通知|的公告|$)/.test(t)
 if(independent&&!people&&!hasTable&&!(primary&&personalPrivacy.test(body))&&(attachment||primary)&&!/(?:评审|遴选|审核|入选|评选|核准)结果|拟入选|名单公示|部分项目的公示|标识项目的公示/.test(t)){
   const core=compact(policyBody(lines).join(''))
   if(core.length>=120&&/(?:应当|必须|不得|负责|实行|执行|规定|实施|自.{0,12}起|第.{1,5}条|要求|应于|按照)/.test(core))return 'policy'
 }
 if(people&&!/(?:成交|中标)结果公告|中标\(成交\)结果公告|施工许可证办理情况公示/.test(t))return 'personal'
 if(primary||attachment&&(/公布|公示|认定|核准|表彰|入围|确定|遴选/.test(t)||compact(body).length<400||list.test(files))||/现将.{0,40}名单.{0,4}(?:公示|公布|公告)/.test(body))return 'roster'
 if(attachment||tableHeader(body))return 'policy'
 return undefined
}
export function policyBody(lines:string[]){
 const end=lines.findIndex(p=>/^(?:[一二三四五六七八九十\d]+[、.．]?\s*)?主要完成人/.test(p.trim())||appendix.test(p.trim())||tableHeader(p)||hasRosterTableHeader(p)||isRosterHeadingLine(p)||personal.test(compact(p))||/^(?:姓名|序号|名单|名册|花名册|专家名单|人员名单|项目名单|企业名单|单位名单)[：:、，,\s]*$/.test(p.trim()))
 return (end<0?lines:lines.slice(0,end)).filter(p=>!rosterText(p)&&!/^\s*(?:附件|附表|附录)/.test(p))
}
export function publicInput<T extends Input>(a:T):T|undefined{
 const kind=readingScope(a)
 if(!kind)return a
 if(kind!=='policy')return
 const bodyParagraphs=policyBody(a.bodyParagraphs??[])
 return bodyParagraphs.length?{...a,bodyParagraphs,attachments:[]}:undefined
}
export function titleClassification(title:string){
 const t=compact(title)
 if(serviceKind(t))return {docType:'公共服务' as DocType,domainTags:serviceHousing(t)?['住房保障'] as DomainTag[]:[] as DomainTag[]}
 if(materialSeries.test(t))return {docType:'行业动态' as DocType,domainTags:['绿色建筑'] as DomainTag[]}
 if(greenBatch.test(t))return {docType:'项目与试点' as DocType,domainTags:['绿色建筑'] as DomainTag[]}
 const docType:DocType=/建筑业企业金融支持|生态环境法典/.test(t)?'政策法规'
   :/行政权力事项委托书/.test(t)?'监管与许可'
   :/科学技术奖拟提名项目|科学技术计划项目/.test(t)?'项目与试点'
   :/办法|细则|政策|规定|条例|指导意见|实施意见|措施|实施方案/.test(title)?'政策法规'
   :/资质|注册|审批|许可|备案|从业|执业|考核|招聘|资格|任免|检查|处罚|核准/.test(title)?'监管与许可'
   :/标准|规范|规程|导则|图集/.test(title)?'标准规范'
   :/全面复工/.test(title)?'行业动态'
   :/项目|试点|示范|标识|案例|课题|科技计划|四新|新技术|推广目录|应用目录/.test(title)?'项目与试点':'行业动态'
 const rules:[RegExp,DomainTag][]=[[/房产测绘/,'房地产管理'],[/房产测绘.{0,8}质量检查/,'质量安全'],[/旧村庄改造/,'城市更新'],[/工程系列建设行业.{0,10}专业技术资格|建筑业企业金融支持/,'建筑市场与资质'],[/城乡建设行业.{0,18}科学技术计划项目|广西住房城乡建设科学技术计划项目|科学技术奖拟提名项目/,'建筑科技项目'],[/住房租赁/,'房地产管理'],[/数据要素.{0,16}城市治理/,'BIM与数字住建'],[/智能建造/,'智能建造'],[/智慧建筑/,'智慧建筑'],[/绿色建筑|节能|低碳|绿色建材/,'绿色建筑'],[/装配式|工业化/,'建筑工业化'],[/好房子|好住宅/,'好房子'],[/科技|科研|工法|四新|新技术|推广目录|应用目录/,'建筑科技项目'],[/(?<![A-Za-z])(?:BIM|CIM)(?![A-Za-z])|城市信息模型|数字孪生/i,'BIM与数字住建'],[/城市更新|加装电梯|老旧小区/,'城市更新'],[/保障房|保障性|公租房|配售|住房保障/,'住房保障'],[/物业|房地产|商品房|预售|房屋租赁|公积金/,'房地产管理'],[/市政|燃气|供水|排水|污水|垃圾/,'市政公用'],[/安全|工程质量|质量检测|消防/,'质量安全'],[/招标|投标|中标/,'工程招投标'],[/资质|注册|施工许可|建造师|建筑师|从业|执业|施工企业/,'建筑市场与资质']]
 return {docType,domainTags:[...new Set(rules.filter(([p])=>p.test(title)).map(([,tag])=>tag))].slice(0,3)}
}
export const notices={title_only:classificationOnly,lottery:'摇号通知及结果仅分类，不进行 AI 精读。名单及个人结果请查阅官网原文。',image:'图片正文仅按官网公开标题分类，不进行 AI 精读',personal:'个人名单仅按官网公开标题分类，不进行 AI 精读',roster:'名单类信息仅按官网公开标题分类，不进行 AI 精读'}
export function readingNotice(a:PublicArticle){
 const note=a.readingLimit==='image'&&a.decision
   ?'图片正文仅依据官网公开标题判断，不进行 AI 精读'
   :a.readingLimit==='personal'&&serviceKind(a.title)&&a.bodyParagraphs?.length
     ?'保留公开办理说明，个人名单请查阅官网原文'
     :a.readingLimit?notices[a.readingLimit]:''
 return [note,a.officialClassification&&!note&&!titleSupplement(a.title)||a.decision?.tierReason===classificationOnly||a.attachmentUnavailable?classificationOnly:''].filter(Boolean).join('。')
}

// The two unchanged v5 notices below were not cleared for restoring their cached classifications.
const priorHolds=new Set([
 'f47c7a3f9ca4ab3d2ad7247e7f1a05d33475a5a10183d363ac2f82ae0af7ec10',
 'a75d5e2d30c7611702d2b32590b54e85d81bfac5aeaeefbd1c7502c2ea66a7a2',
])
export function applyLimit(a:PublicArticle){
 const service=serviceKind(a.title)
 if(service&&a.officialClassification&&!a.readingLimit&&a.officialClassification.docType!=='公共服务')a.attachmentUnavailable=true
 applyReadingLimit(a)
 if(service)classifyService(a)
}
function applyReadingLimit(a:PublicArticle){
 let kind:Limit|'policy'|undefined=readingScope(a)
 if(kind==='policy'&&priorHolds.has(hash([a.title,a.bodyParagraphs,a.attachments])))kind='roster'
 if(kind==='roster'&&materialSeries.test(a.title)&&a.decision?.tier==='L1'&&!a.ai)return
 if(!a.decision&&!a.ai&&!a.officialClassification&&titleSupplement(a.title))a.officialClassification=titleClassification(a.title)
 if(!kind)return
 if(kind==='policy'){
   // A legacy reading based on a roster attachment cannot stand in for a policy-only reading.
   const t=compact(a.title),lines=a.bodyParagraphs??[]
   if(a.ai?.attachmentUsed&&a.attachments.some(f=>rosterText(f.name))&&(!substantiveNotice(t,lines)||catalogPromotionTitle.test(t))){
     delete a.ai
     if(a.decision)a.decision={...a.decision,tier:'L1'}
   }
   return
 }
 if(kind==='image'&&a.decision&&!isRestrictedTitle(a.title)){
   a.readingLimit=kind
   delete a.officialClassification
   delete a.ai
   a.attachmentUnavailable=false
   a.bodyBlocks=undefined
   a.bodyParagraphs=[]
   a.excerptParagraphs=[]
   return
 }
 a.attachmentUnavailable=!!(a.attachmentUnavailable||a.officialClassification&&!a.readingLimit&&!serviceKind(a.title)||a.decision?.tierReason===classificationOnly||a.ai?.attachmentNotes&&!a.ai.attachmentUsed)
 a.readingLimit=kind
 a.officialClassification=titleClassification(a.title)
 delete a.ai
 delete a.decision
 if(kind==='title_only'){
   a.attachments=[]
   a.bodyBlocks=undefined
   a.bodyParagraphs=[]
   a.excerptParagraphs=[]
   a.attachmentUnavailable=false
 }else if(kind==='lottery'||(serviceKind(a.title)&&(kind==='personal'||kind==='roster'))){
   const safe=procedure(a)
   a.bodyBlocks=undefined
   a.bodyParagraphs=safe
   a.excerptParagraphs=safe.slice(0,3)
   a.attachments=[]
 }else if(kind==='personal'||kind==='image'){
   a.bodyBlocks=undefined
   a.bodyParagraphs=[]
   a.excerptParagraphs=[]
 }
}
