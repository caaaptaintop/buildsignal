import type {PublicArticle} from '../contracts/index.js'

const policy=/关于规范|配售管理|配租管理|管理细则|试点方案|政策解读|政策性文件|政策通知|分配政策|配售政策|配租政策|政策措施|行动计划|保障政策|暂行规则|管理规则|制度|建设方案|发展规划|征求意见|意见征集|政策问答|办法|条例|实施细则|规定|改革|实施方案|试点|技术标准|技术导则|技术规程|图集|管理条例|试行|规范性文件|标准解读|政策调整|进一步规范|进一步优化|工作指引|实施意见|指导意见|监管要求|支持政策/
const other=/分配机制|规范管理|建设管理|运营管理|改革试验|政策宣传|政策培训|采购|招标|中标|成交|技术服务项目|典型案例|工作会议|召开|活动圆满|顺利举行|培训班|考试合格|考试成绩|考后资格|合格标准|业务培训|申报名单|办理情况|办理结果|资质审批/
const housing=/配售通告|配售公告|房屋配售|保障性住房|人才住房|公共租赁住房|配售住房|住房配售|住房摇号|住房选房|住房租赁|住房认购|住房认租|保障性商品住房|安居住房|住房分配|商品房|保障房|安居房|安居型|租赁房|保租房|公租房|人才房|共有产权房|廉租房|经济适用房|房源|住保[售租]|选房|配租/
export function serviceKind(title:string){
 const t=title.normalize('NFKC').replace(/\s+/g,'')
 if(policy.test(t)||other.test(t))return
 if(/摇号|抽签/.test(t)&&/公告|公示|通告|通知|公布|公证|分配|结果|安排|顺序|选房|摇号$|摇号时间|摇号地点/.test(t))return 'lottery'
 if(housing.test(t)&&/配租|选房|配售(?!型)|认[租购]|房源|轮候家庭|购买需求征集|登记报名|续租合同签订|分配报名|资格申请家庭/.test(t))return 'housing'
 if(/考试报名|报考安排|考试报考|报名参加.{0,30}考试|考试延期|考试时间|考试地点|考试暨入库|考试(?:有关|相关|考务|工作|的通知|安排)|考务工作|考核报名|准考证打印|打印准考证|报名缴费|资格考试.{0,12}报名|资格考试考务|恢复.{0,40}考试|暂停.{0,40}考试/.test(t))return 'exam'
 if(/业务办理|办事服务时间|延时服务公告|业务暂停|业务恢复|业务系统维护|业务办理时间|办事指南|办理指南|业务受理|窗口服务安排|服务窗口.{0,15}(?:调整|时间|搬迁)|(?:暂停|恢复|调整|延长|变更|集中)(?:.{0,18})(?:办理|受理|业务|系统服务|服务时间)|(?:办事|政务|服务)大厅.{0,14}(?:时间|搬迁|暂停|恢复)|(?:证书|证件)领取|领取.{0,24}证书|集中办理/.test(t))return 'office'
}
export function serviceHousing(title:string){
 return housing.test(title.normalize('NFKC').replace(/\s+/g,''))
}

// Keep narrative instructions only. Never reconstruct data rows or table cells from an applicant list.
const boundary=/^(?:附件|附表|附录|附[:：]|序号|姓名|申请人姓名|证件号|身份证号|认购编号[\s|]|(?:[一二三四五六七八九十]+、)?(?:申请人|申请家庭|认购家庭|轮候家庭|入围|中签|选房顺序|摇号结果|公证摇号)名单[:：]?$)/
const sensitive=/^(?:\d+[.、]?)?\s*[\u4e00-\u9fff]{2,4}\s+\d|姓名|公民身份|证件|手机|联络人|家庭编号|认购编号[：:]|申请人[：:]|户主|申请家庭[：:]|中签人[：:]|[\u4e00-\u9fff][某*＊][\u4e00-\u9fff*＊]|(?:房号|证件号|选房号|受理号|申请编号)[：:]|\d{7,}|\d{3,}[*＊xX]{2,}|[*＊]{2,}|[\w.+-]+@|\bhttps?:|联系电话|联系方式|咨询电话|联系人|身份证|证件号码|住址|个人信息|(?:编号|申请号|顺序号|电话|家庭成员)\s*[:：]|(?:先生|女士|同志)(?:[，。]|$)/
// Stop at a list introduction, not a procedural “有关事项通告如下”.
const listIntro=/(?:名单|名册|摇号结果|中签结果|选房顺序|资格审核明细|配售结果|配租结果)(?:明细|公示|公布)?如下/
const individualResult=/(?:^|[。;:])(?:\d+[.、)]?)?[\p{Script=Han}]{2,4}[,、:](?:认购|认租|配售|配租|选房|申请|报名)?(?:资格)?(?:审核|初审|终审|复核)?(?:未?通过|不?合格(?!认[租购]家庭|申请家庭)|获批|中签|入围)/u
const maskedName=/\p{Script=Han}[*×]|[*×]\p{Script=Han}/u
const splitNumber=/\d(?:[\s().‐‑–—-]*\d){9,}|(?:电话|咨询|联系|热线)[:\s]*(?:\d[\s().‐‑–—-]*){7,}/
export function procedure(a:PublicArticle){
 const lines=a.bodyParagraphs??a.excerptParagraphs??[]
 const safe:string[]=[]
 for(const line of lines){
  const p=line.trim()
  const normalized=p.normalize('NFKC').replace(/\p{Cf}/gu,'')
  const compact=normalized.replace(/\s+/g,'')
  if(listIntro.test(compact))break
  const phoneCheck=normalized.replace(/\b(?:19|20)\d{2}[-.]\d{1,2}[-.]\d{1,2}\s+\d{1,2}:\d{2}\b/g,'')
  if(individualResult.test(compact)||maskedName.test(compact)||splitNumber.test(phoneCheck))continue
  if(/(?:姓名|申请人|中签人|申请家庭|认购人|认租人)[：:]\s*[\u4e00-\u9fff]{2,4}/.test(p)||/^(?:[0-9]+[.、\s]+)?[\u4e00-\u9fff]{2,4}[，,、\s]+(?:男|女|中签|入围|获配|选房|摇号)/.test(p))break
  if(/^(?:名单|人员信息|中签名单|中签结果明细|申请家庭信息|获配家庭|候选人列表|拟配售家庭名单|(?:合格|通过|入围)人员|申请人名单|申请人信息|选房顺序表)/.test(p)||boundary.test(p)||/^\d+[、.\s]+.{0,50}(?:名单|摇号结果)$/.test(p))break
  // A description of redaction is safe; any identifiers elsewhere in the same paragraph still disqualify it.
  const check=normalized.replace(/(?:申请人)?姓名[、和及]身份证号码?信息将进行脱敏处理/g,'')
  if(/(?:申请人|户主|中签人|候选人|认购人|认租人|申请家庭(?!名单|摇号工作))[:：\s]*[\u4e00-\u9fa5]{2,4}(?:[，,、\s]|中签|获得|入围)|(?:^|[；;])(?:\d+[.、\s]*)?[\u4e00-\u9fa5]{2,4}(?:中签|获配|摇号编号)/.test(check))continue
  if(sensitive.test(check)||/[|\t]/.test(p)||/^(?:\d+[、.\s]+)?[\u4e00-\u9fff]{2,4}\s*[,，、：:]\s*(?:男|女|中签|配售|配租|选房|摇号)/.test(p))continue
  if(/摇号|通知|配租|配售|报名|选房|分配|登记|房源|公证|监督|轮候|资格|公示|发布|认购|认租|系统|规定|审核|通告|申请|公布|合格|办理|流程|安排|交房|签约|签订|考试|时间|地点|结果|不收费|代办|领取|申诉|异议|复核|注意事项|提交|材料|缴费|受理|业务|签收|邮寄|申报|^特此/.test(p))safe.push(p)
 }
 while(safe.length&&/^(?:[一二三四五六七八九十]+、|[（(][一二三四五六七八九十]+[）)])[^。]{0,22}$/.test(safe.at(-1)!))safe.pop()
 if(safe.length){
  const last=safe.pop()!.replace(/(^|[。！？])现就有关事项通知如下[：:。]?$/,'$1')
  if(last)safe.push(last)
 }
 return safe
}

export function classifyService(a:PublicArticle){
 const kind=serviceKind(a.title)
 if(!kind)return
 const isHousing=serviceHousing(a.title)
 if(a.decision){
  a.decision={...a.decision,docType:'公共服务'}
  if(isHousing){
   a.decision.domainTags=['住房保障']
   a.decision.coreTracks=[]
   delete a.decision.domainTagProbs
   delete a.decision.coreTrackProbs
   if(a.ai)a.ai={...a.ai,tags:['住房保障']}
  }
 }else{
  a.officialClassification={docType:'公共服务',domainTags:isHousing?['住房保障']:a.officialClassification?.domainTags??[]}
 }
}
