import {serviceKind} from '../shared/public-service.js'
import {maskContacts} from '../ai/client.js'
import {distinct,sameDocuments} from './same-document.js'
import { hash } from '../ai/types.js'
import { coreTracks, docTypes, domainTags, generalDomains,
  type DomainTag, type PublicArticle, type PublicDailyBrief, type PublicEventCluster } from '../contracts/index.js'
import { selectArticleTags } from '../shared/article-tags.js'

export const m3Entries = {
  'daily/index.html': '日报',
  'featured/index.html': 'AI 精选',
  'clusters/index.html': '热点归组',
  'tags/index.html': '专题标签',
} as const

export const tagSlugs = {
  智能建造: 'smart-construction', 智慧建筑: 'smart-buildings', 绿色建筑: 'green-building',
  建筑工业化: 'industrialized-construction', 好房子: 'quality-housing',
  建筑科技项目: 'construction-tech-projects', BIM与数字住建: 'bim-digital-housing', 城市更新: 'urban-renewal',
  住房保障: 'housing-security', 房地产管理: 'real-estate', 市政公用: 'municipal-utilities',
  质量安全: 'quality-safety', 工程招投标: 'project-bidding', 建筑市场与资质: 'construction-market-qualifications',
} satisfies Record<DomainTag, string>

export const tagGroups = { 核心重点赛道: coreTracks, 通用住建领域: generalDomains } as const

export function isFeatured(article: PublicArticle) {
  if(serviceKind(article.title)==='lottery')return false
  return article.decision ? article.decision.tier === 'L2' : (article.ai?.importanceScore ?? 0) >= 70
}

export const featuredPriorityLabel = '仅看重点'

export function isPriority(article: PublicArticle) {
  return isFeatured(article) && (article.decision?.importanceScore ?? article.ai?.importanceScore ?? 0) >= 80
}

export function filterPriority(articles: PublicArticle[]) {
  return articles.filter(isPriority)
}

export function articleDomainTags(article: PublicArticle): DomainTag[] {
  const tags = article.officialClassification?.domainTags ?? article.decision?.domainTags ?? article.ai?.tags ?? []
  return selectArticleTags(tags, article.decision?.domainTagProbs, article.decision?.coreTrackProbs)
}

export function prepareAi(articles: PublicArticle[], clusters: PublicEventCluster[], briefs: PublicDailyBrief[], documents=sameDocuments(articles)) {
  const enriched = articles.filter(article => article.ai != null)
  const featured = distinct(articles.filter(isFeatured),documents)
    .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt) || right.id - left.id)
  // Match the reviewed revisions only. IDs may change after combining production snapshots.
  const versions = new Map(articles.map(a=>[hash([a.sourceId,a.originalUrl,a.publishedAt,a.title,a.bodyParagraphs]),a]))
  const related = new Map<number,{article:PublicArticle,label:string}>()
  for (const [other,primary,label] of [
    ['5167aa2c179d1778278b0776f3bc0fb7bb28a12e1198ecb62566d7b0838e6ced','7290272450089cf89b5a9d61a46d49ece5e66ae425777b74512199a4dcccfc63','相关报道'],
  ]){
    const left=versions.get(other), right=versions.get(primary)
    if(!left||!right)continue
    related.set(left.id,{article:right,label})
    related.set(right.id,{article:left,label})
  }
  const byTag = new Map<DomainTag, PublicArticle[]>(domainTags.map(tag => [tag, []]))
  const byDocType = new Map(docTypes.map(type => [type, [] as PublicArticle[]]))
  for (const article of articles) {
    for (const tag of articleDomainTags(article)) byTag.get(tag)!.push(article)
    const type=article.decision?.docType??article.officialClassification?.docType
    if(type)byDocType.get(type)!.push(article)
  }
  for(const [tag,rows] of byTag)byTag.set(tag,distinct(rows,documents))
  const clustersByArticle = new Map<number, PublicEventCluster[]>()
  const orderedClusters = [...clusters].map(cluster => ({
    ...cluster,
    title: redactContacts(cluster.title),
    summary: hasSensitiveContact(cluster.summary) ? '' : cluster.summary,
  })).sort((left, right) => right.latestPublishedAt.localeCompare(left.latestPublishedAt)
    || right.id - left.id)
  for (const cluster of orderedClusters) {
    for (const { articleId } of cluster.members) {
      const groups = clustersByArticle.get(articleId) ?? []
      groups.push(cluster)
      clustersByArticle.set(articleId, groups)
    }
  }
  return {
    articles: new Map(articles.map(article => [article.id, article])), enriched, featured, related, byTag, byDocType, clustersByArticle,
    clusters: new Map(orderedClusters.map(cluster => [cluster.id, cluster])),
    briefs: [...briefs].sort((left, right) => right.briefDate.localeCompare(left.briefDate)),
  }
}

export type SiteAi = ReturnType<typeof prepareAi>

// 读取附件失败、“具体以官网为准”这类说明不是内容，按分句去掉；政策里的条件、日期、分值一律保留。
const readFailure = new RegExp([
  '未(?:能|成功|完整|完全|被)*(?:读出|解析(?:出|成功))|未能完整读取',
  '(?:附件|正文|全文|文本|条文)[^，。；]{0,60}(?:未能?(?:成功|完整)?(?:读取|解析|提取|取得正文|获取正文)|无法(?:读取|解析|提取)|暂?未(?:取得|获取)[^，。；]{0,4}正文)',
  '(?:附件|文件|正文|标准|导则)[^，。；]{0,60}(?:下载|解析)(?:或(?:下载|解析))?失败',
  '(?:附件|格式|正文)[^，。；]*无法解析|因文件无法解析|未在[^，。；]{0,12}读出',
  '(?:正文|原文|官网|文本|页面|附件)[^，。；]{0,20}仅(?:包含|含)(?:发布|发文|批准|印发|转发|通知|公告|水印)',
  '(?:附件|正文|附录|附表|条|节|章|内容|部分|用表)[^，。；]*超(?:出|过)?(?:本次)?提取上限|因(?:本次)?提取上限|超出本次提取上限',
  '暂?无可提取|无可读附件|抓取正文|本次输入|未取得(?:附件)?正文|仅(?:识别|提取|读)(?:到|出|至)',
  '未附(?:文件全文|具体[^，。；]{0,6}(?:条文|条款))|原文(?:截断|未载明)|正文[^，。；]{0,20}(?:截断|缺失)',
  '(?:正文|附件|通知|公告)[^，。；]{0,40}(?:未包含(?:具体|标准)|未提供(?:文本|可解析|可读))',
  '^(?:目前|本次|当前|但|因|由于)*(?:官网|公告|通知|发布|文本|页面)*(?:正文|文本|页面)(?:与附件|及附件)?仅(?:含|包含|为)',
].join('|'))
const disclaimer = /^(?:但|且|请)?(?:具体|完整|详细|详情|标准|内容|其余|实际|附件|案例|以).{0,60}?(?:官网|官方|原文|(?:标准|规范|正式)文本|标准出版物).{0,24}为准$|^请(?:查看|查阅|参阅)官网(?:附件|原文)/
// 紧跟在读取失败后面的分句，多是“无法核实…”“须在官网下载”等补充说明。
const failureTail = /^(?:且|故|因此|但)?(?:具体|完整|详细|详情|其余|所附|附件|无法核实|未(?:包含|展开|提供|公开|列明))|为准$|官网[^，。；]{0,30}(?:下载|查询|查看)/
// 带条件或要求的分句是政策内容，哪怕提到附件、解析也不能删。
const ruling = /的$|不得|不予|应当|必须|视为|拒收|逾期/
export function dropProcessNotes(value: string) {
  return value.replace(/(?:与|及)(?:附件|提取|读取|正文)(?:说明|情况)(?=：)/g, '')
    .replace(/[（(][^（）()]{0,120}[）)]/g, note => /^.(?:原文|正文)?截断.$/.test(note) ? '……'
      : readFailure.test(note.slice(1, -1).replace(/^注：/, '')) ? '' : note)
    .split(/(?<=[。；！？\n])/).map(sentence => {
      const end = /[。；！？\n]+$/.exec(sentence)?.[0] ?? ''
      const clauses = sentence.slice(0, sentence.length - end.length).match(/(?:（[^）]*）|[^，])+/g) ?? []
      let failed = false
      const kept = clauses.filter(clause => {
        // 要点可能带“附件读取说明：”这样的小标题，冒号后的内容也要判断。
        const parts = [clause.trim(), clause.slice(clause.indexOf('：') + 1).trim()]
        if (ruling.test(clause.trim())) return true
        if (parts.some(part => readFailure.test(part))) return !(failed = true)
        return !parts.some(part => disclaimer.test(part)) && !(failed && failureTail.test(clause.trim()))
      })
      if (kept.length === clauses.length) return sentence
      const text = kept.join('，').trim()
      const bare = failed && kept.every(clause => /附件|正文/.test(clause))
      if (text.length < 6 || bare || /^(?:因|由于|目前|但|鉴于)/.test(text) && !/\d/.test(text) && !ruling.test(text)) return ''
      // 删完只剩“……截止日前”这样的半句，不如保留原句。
      return /(?:前|后|时|内|期间)$/.test(text) && !/(?:前|后|时|内|期间)$/.test(clauses.at(-1)!) ? sentence : text + (end || '。')
    }).join('').trim().replace(/[；，]$/, '。')
}

// 强敏感联系方式检测与脱敏：覆盖全角变形、空格/连字符分段手机号、座机、400、身份证与国际化邮箱。
const contactSep = '[\\s._—–－-]+'
const mobilePattern = `(?<!\\d)(?:\\+?86${contactSep}?)?1[3-9](?:\\d{9}|\\d${contactSep}\\d{4}${contactSep}\\d{4}|\\d${contactSep}\\d{3}${contactSep}\\d{5}|\\d${contactSep}\\d{8}|\\d{2}${contactSep}\\d{3}${contactSep}\\d{4}|\\d{2}${contactSep}\\d{4}${contactSep}\\d{3}|\\d{2}${contactSep}\\d{7}|\\d(?:${contactSep}\\d{2}){4})(?!\\d)`
const landlinePattern = `(?<!\\d)(?:0\\d{2,3}${contactSep}?\\d{7,8}|400${contactSep}?\\d{3}${contactSep}?\\d{4})(?!\\d)`
const idCardPattern = '(?<!\\d)[1-9]\\d{5}(?:19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx](?!\\d)|(?<!\\d)[1-9]\\d{14}(?!\\d)'
const intlEmailPattern = `[^\\s@<>()[\\],;:"']+@[^\\s@<>()[\\],;:"']+\\.[^\\s@<>()[\\],;:"']+`
const segmentedMobile = new RegExp(mobilePattern)
const landline = new RegExp(landlinePattern)
const idCard = new RegExp(idCardPattern)
const intlEmail = new RegExp(intlEmailPattern, 'u')
const mobileGlobal = new RegExp(mobilePattern, 'g')
const landlineGlobal = new RegExp(landlinePattern, 'g')
const idCardGlobal = new RegExp(idCardPattern, 'g')
const intlEmailGlobal = new RegExp(intlEmailPattern, 'gu')

export function hasSensitiveContact(value: string) {
  const norm = value.normalize('NFKC')
  return maskContacts(norm) !== norm
    || /@|联系人|联系电话|身份证|手机号(?:码)?|申请人[:：]/.test(norm)
    || intlEmail.test(norm)
    || segmentedMobile.test(norm)
    || landline.test(norm)
    || idCard.test(norm)
}

export function redactContacts(value: string) {
  if (!hasSensitiveContact(value)) return value
  const norm = value.normalize('NFKC')
  return maskContacts(norm)
    .replace(intlEmailGlobal, '[隐去]')
    .replace(mobileGlobal, '[隐去]')
    .replace(landlineGlobal, '[隐去]')
    .replace(idCardGlobal, '[隐去]')
}

// 只去掉模型给文章打的分，如“重要性：85/100”。评审指标里的“重要性：30分”是事实，不能动。
const selfScore = /[（(【[]?(?:重要性|关注度|优先级|重要度)(?:评分|得分)?[ \t]*[：:][ \t]*\d{1,3}(?:\.\d+)?[/／]100分?[）)】\]]?/g
export function cleanAiText(value: string) {
  return dropProcessNotes(value).replace(selfScore, '')
    .replace(/^[\s：:，,；;。·、-]+|[\s：:，,；;·、-]+$/g, '').trim()
}
