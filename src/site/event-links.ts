import type { DomainTag, PublicArticle, PublicEventCluster } from '../contracts/index.js'
import { documentName, documentNames, documentNumbers, eventRoles, sameEvent } from '../shared/event-groups.js'
import { articleDomainTags, cleanAiText, hasSensitiveContact, redactContacts } from './ai.js'
import { articleSummary } from './pages.js'
import { sameDocuments } from './same-document.js'
import { sourceIdentity } from './local-sources.js'
import { coverage } from './reviewed-topics.js'

export { eventRoles }
const earliest = (a: PublicArticle, b: PublicArticle) => a.publishedAt.localeCompare(b.publishedAt) || a.id - b.id
const central = (a: PublicArticle) => a.sourceId === 'official-mohurd'
const provincial = (a: PublicArticle) => /省|自治区|^(?:北京|天津|上海|重庆)/.test(a.sourceName ?? '')
const allowedEventRoles = new Set<string>(eventRoles)

export function eventRole(a: PublicArticle, lead?: PublicArticle) {
  const t = a.title
  if (/采纳情况|意见.{0,8}(?:反馈情况|反馈结果|反馈公示|采纳)|反馈结果|意见反馈$/.test(t)) return '意见反馈'
  if (/解读|答记者问|问答|图解|一图/.test(t)) return '官方解读'
  if (/征求意见|征集意见|意见稿/.test(t)) return '公开征求意见'
  if (/继续实施|继续施行|继续执行|延长.{0,25}有效期/.test(t)) return '延续执行'
  if (/关于废止/.test(t)) return '政策废止'
  if (/转发/.test(t)) return provincial(a) ? '省级转发' : '市级转发'
  if (/办理(?:结果|情况|答复)|(?:提案|建议|议案).{0,12}(?:答复|复函|办理)|答复函|复函|批复/.test(t)
    || (!/公示/.test(t) && /(?<!拟)(?:验收|审批|核准)结果/.test(t))) return '办理结果'
  if (/公示|名单|结果|通报/.test(t.replace(/信息公示/g, ''))) return '阶段公示'
  if (/申报|征集|推荐|遴选|报名/.test(t)) return '申报征集'
  if (/召开|工作会议|推进会/.test(t)) return '工作部署'
  if (/修订|修正/.test(t)) return '修订发布'
  if (/发布.{0,10}标准|批准发布/.test(t)) return '标准发布'
  if (/贯彻|落实/.test(t)) return '地方落实'
  if (/印发|发布|颁布/.test(t)) return central(a) ? '中央原发' : '政策发布'
  if (a.decision?.docType === '行业动态') return '相关报道'
  if (central(a)) return '中央原发'
  if (/细则|操作规程|指引|指南|配套|实施办法/.test(t)) return '配套细则'
  if (/实施意见|实施方案|工作方案/.test(t)) return '地方落实'
  return a === lead ? '政策发布' : '关联发布'
}

export function eventText(a: PublicArticle) {
  const summary = cleanAiText(articleSummary(a) || '')
  if (summary && !hasSensitiveContact(summary)) {
    const sentence = summary.match(/^.{1,120}?[。！？]/u)?.[0] ?? (summary.length <= 120 ? summary : '')
    if (sentence) return sentence
  }
  for (const paragraph of a.bodyParagraphs ?? a.excerptParagraphs) {
    const first = paragraph.trim().match(/^.{10,120}?[。！？]/u)?.[0]
    if (first && !hasSensitiveContact(first) && !/联系方式|电话|附件|请查阅|联系人|邮箱|扫描件|https?:/.test(first)
      && /有效期|施行|废止|自.{0,12}起|申报时间|截至|征求意见|正式发布|延长|继续实施/.test(first)) return first
  }
  return ''
}

function inheritTags(members: PublicArticle[]): DomainTag[] {
  const counts = new Map<DomainTag, number>()
  for (const a of members) if (!a.readingLimit) for (const tag of articleDomainTags(a)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  return [...counts].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'zh-CN')).slice(0, 3).map(([tag]) => tag)
}
function eventScore(members: PublicArticle[]) {
  const top = Math.max(0, ...members.map(a => a.decision?.importanceScore ?? a.ai?.importanceScore ?? 0))
  const sources = new Set(members.map(a => a.sourceId)).size
  return Math.min(100, Math.round((top || 50) + 4 * (sources - 1) + (members.some(central) ? 8 : 0)))
}

// 发布动词必须直接指向目标《文件》本身，避免把“印发《条例》学习宣传方案”误认为发布该条例。
function isDirectIssuance(a: PublicArticle, key: string, issuedSet: Set<PublicArticle>) {
  if (issuedSet.has(a)) return true
  const norm = a.title.normalize('NFKC')
  if (/转发|征求意见|征集意见|解读/.test(norm)) return false
  const m = /(?:批准(?:发布|印发)?|印发|发布|公布|颁布)(?:关于)?(?:[一-龥]{1,12}(?:标准|规范|规程))?\s*[《〈]([^《》〈〉]+)[》〉]\s*(?:的通知|的公告|的通告|的决定|的函)?$/.exec(norm)
  return Boolean(m && documentName(m[1]) === key)
}

const reviewed = new Map<string, typeof coverage[number]>()
for (const topic of coverage) for (const section of topic.sections) for (const item of section.items)
  if (item.revision) reviewed.set(item.revision, topic)

type Candidate = { key: string; title: string; members: PublicArticle[]; priority: number }
const campaign = /修订|修正|修改|专项行动|专项整治|集中整治|集中行动|集中宣传|宣贯/
const routine = /学习宣传|年终工作|质量月|普法宣传|年度报告|培训班/
const action = /印发|发布|公布|修订|修正|废止|实施|贯彻|落实|执行|根据|依据|按照|转发|对照|配套|申报|验收|解读|评估|公示|反馈|采纳/
const bodyOf = (a: PublicArticle) => (a.bodyParagraphs ?? a.excerptParagraphs).join('\n')
const annual = (t: string) => t.match(/(?:19|20)\d\d年|第[一二三四五六七八九十\d]+批/g)?.join('') ?? ''

// 同一批次可以跨年办理。年度和批次从事项名称中提取，不以报道的发布日期分割。
function candidates(articles: PublicArticle[]) {
  const names = new Map<string, { title: string; named: Set<PublicArticle>; own: Set<PublicArticle>; cited: Set<PublicArticle> }>()
  const groups = new Map<string, Candidate>()
  function add(key: string, title: string, a: PublicArticle, priority: number) {
    const group = groups.get(key) ?? { key, title, members: [], priority }
    if (!group.members.includes(a)) group.members.push(a)
    groups.set(key, group)
  }
  function doc(key: string, title: string) {
    const found = names.get(key) ?? { title, named: new Set(), own: new Set(), cited: new Set() }
    names.set(key, found)
    return found
  }
  const policyByArticle = new Map<PublicArticle, string>()
  const issuers = new Map<string, PublicArticle[]>()
  const citations = new Map<string, PublicArticle[]>()
  for (const a of articles) {
    const body = bodyOf(a)
    const topic = reviewed.get(sourceIdentity(a)) ?? coverage.find(t => matchesTopic(t.name, a, body))
    if (topic) add('review:' + topic.name, topic.title, a, 5)
    if (routine.test(a.title)) continue
    // 同一机关的印发、续期、修订、解读以主体文件名归组，保留不同配套细则。
    const normalized = a.title.normalize('NFKC').replace(/[《》〈〉]/g, '')
    const policy = normalized.match(/(?:关于)?(?:重新印发|印发|继续实施|继续施行|继续执行|延长|简易修改|修订|发布)([^()]{6,80}?(?:办法|规定|细则|规程|指引|方案|条例|规范|规则|指南|标准))(?:有效期)?(?:\([^()]*\))?(?:的通知|的公告|的决定|$)/)
    if (policy && !policy[1].includes('关于')) {
      const key = documentName(policy[1])
      const found = doc(key, policy[1])
      found.named.add(a)
      policyByArticle.set(a, key)
      if (!/解读|转发|征求|采纳|反馈/.test(a.title)) {
        found.own.add(a)
        found.title = policy[1]
      }
    }
    const project = normalized.match(/((?:19|20)\d\d年度?.{4,50}?(?:项目|工程|试点|专项行动|大赛))(?:申报|验收|评审|征集|推荐|立项|工作|名单|公示|结果|的通知)/)
    if (project) add('project:' + a.sourceId + documentName(project[1]) + annual(normalized), project[1], a, 2)
    for (const { key, title } of documentNames(a.title)) {
      const found = doc(key, title)
      found.named.add(a)
      if (!policyByArticle.has(a) && /解读|征求意见|意见反馈|采纳情况/.test(a.title)) policyByArticle.set(a, key)
      if (!/意见稿|送审稿|草案/.test(title)) found.title = title
    }
    const at = a.title.indexOf('关于')
    if (at >= 0) {
      const title = a.title.slice(at).trim()
      const record = doc(documentName(title), title)
      if (/转发/.test(a.title.slice(0, at))) record.named.add(a)
      else record.own.add(a)
    }
    const subject = a.ai?.eventTopicKey?.trim()
    if (subject && documentName(subject).length >= 10 && !hasSensitiveContact(subject)
      && /年度|试点|工程|项目|专项行动|办法|条例|标准|方案/.test(subject)) {
      const scope = annual(a.title) || annual(subject)
      add('topic:' + documentName(subject) + scope, subject, a, 1)
    }
    const header = body.slice(0, 180).replace(a.title, '').trim().split(/[《。；：\n]/)[0]
    const own = /解读|转发|依据|贯彻|落实|根据|延长|继续|废止/.test(a.title) ? undefined
      : documentNumbers(a.title)[0] ?? (/^[一-龥]{1,10}\s*[〔【［\[]/.test(header) && !/根据|依据|按照|落实|参照|执行/.test(header) ? documentNumbers(header)[0] : undefined)
    if (own)
      issuers.set(own, [...(issuers.get(own) ?? []), a])
    for (const sentence of (a.title + '\n' + body).split(/[。；\n]/)) {
      if (!action.test(sentence)) continue
      if (sentence !== a.title) for (const { key, title } of documentNames(sentence)) doc(key, title).cited.add(a)
      for (const number of documentNumbers(sentence))
        if (number !== own) citations.set(number, [...(citations.get(number) ?? []), a])
    }
  }
  for (const [number, originals] of issuers) {
    if (originals.length !== 1 || !citations.has(number)) continue
    const first = originals[0]
    const policy = policyByArticle.get(first)
    if (policy) for (const a of citations.get(number)!) names.get(policy)!.cited.add(a)
    else for (const a of [first, ...citations.get(number)!]) add('number:' + number, first.title, a, 3)
  }
  for (const [key, { title, named, own, cited }] of names) {
    const refs = new Set([...named, ...cited])
    const issued = new Set([...own].filter(a => [...refs].some(b => b !== a && (central(a)
      || a.sourceId === b.sourceId || (own.size === 1 && /转发|贯彻|落实/.test(b.title))
      || (own.size === 1 && /年度|专项行动|试点/.test(key))))))
    let core = [...new Set([...named, ...issued])]
    const longTerm = /(?:条例|规定|办法|细则|定额|标准|规范|规程|规划)$/.test(key)
    const primary = core.some(a => policyByArticle.get(a) === key && own.has(a))
    const direct = primary || core.some(a => isDirectIssuance(a, key, issued) || documentName(a.title) === key)
    if (!core.length && (longTerm || cited.size < 2)) continue
    if (longTerm && !direct) {
      core = core.filter(a => campaign.test(a.title) || /征求意见|解读|采纳情况/.test(a.title))
      if (core.length < 2) continue
    }
    // 单独引用基础法规、编制计划，不足以把不同业务串成一件事。
    if (longTerm && !direct) cited.clear()
    if (/法律|条例|规划|计划|管理规定/.test(key)) for (const a of cited) {
      if (!/贯彻|实施|修订|配套|转发|落实|解读/.test(a.title)) cited.delete(a)
    }
    if (!core.length && !/(?:专项行动|年度|大赛|试点|一件事|改革|推广应用|综合评价)/.test(key)) continue
    // 本身已有独立发布和解读的配套文件，优先跟随自己的文件名。
    const members = new Set(core)
    for (const a of cited) {
      const main = policyByArticle.get(a)
      if (!main || main === key || names.get(main)!.named.size < 2) members.add(a)
    }
    if (members.size < 2) continue
    const sources = new Set([...own].map(a => a.sourceId))
    const separate = sources.size > 1 && ![...own].some(central)
    const label = '《' + title.replace(/《/g, '〈').replace(/》/g, '〉') + '》'
    for (const a of members) {
      if (separate) add(key + ':' + a.sourceId, (a.sourceShortName || a.sourceId) + ' · ' + label, a, 4)
      else add(key, label, a, primary ? 4 : core.length ? 2 : 1)
    }
  }
  return [...groups.values()].filter(g => g.members.length > 1)
    .sort((a, b) => b.priority - a.priority || b.members.length - a.members.length || a.key.localeCompare(b.key))
}

// 已核过的主题也接受新稿。只按具体事项或明确引用扩展，不向引用链的其他文件递归。
function matchesTopic(name: string, a: PublicArticle, body: string) {
  const t = a.title.normalize('NFKC')
  switch (name) {
    case 'green': return /绿色建筑(?:评价)?标识/.test(t)
    case 'sale': return /完善商品住房销售制度|商品住房销售制度改革/.test(t)
      || /(?:依据|贯彻|落实|按照|执行|根据)《(?:住房城乡建设部)?关于完善商品住房销售制度的通知》/.test(body)
      || /建房规〔2026〕3号/.test(body) && /商品住房|预售|现房销售/.test(t)
    case 'home': return /住宅项目规范/.test(t)
      || /住宅|好房子|住房品质/.test(t) && /住宅项目规范|GB\s*55038[-—]2025/.test(body)
    case 'fire': return /海南省建设工程消防设计审查验收疑难问题(?:技术指南|解答)/.test(t)
    case 'hrb': return a.sourceId === 'official-harbin' && /房地产经纪机构.{0,10}(?:信息公示|从业人员管理)/.test(t)
    case 'js': return /江苏省建筑业新技术应用工程/.test(t) || /苏建函质安〔2026〕240号/.test(body)
    case 'ai': return /人工智能.{0,4}(?:城市治理|城市更新)|城市治理.{0,4}人工智能/.test(t)
      || /建办〔2026〕71号|关于实施“人工智能\+城市治理”行动的意见/.test(body)
  }
  return false
}

export function linkEvents(articles: PublicArticle[], clusters: PublicEventCluster[], _today?: string) {
  const eligible = articles.filter(a => !a.readingLimit).sort(earliest)
  const copies = sameDocuments(eligible)
  const unique = eligible.filter(a => !copies.get(a.id)?.some(b => b.sourceId === a.sourceId && b.id < a.id))
  const byId = new Map(eligible.map(a => [a.id, a]))
  const available = clusters.filter(c => c.members.every(m => byId.has(m.articleId)))
    .sort((a, b) => b.articleCount - a.articleCount || b.latestPublishedAt.localeCompare(a.latestPublishedAt) || b.id - a.id)
  const used = new Set(clusters.map(c => c.id))
  const moved = new Map<number, number | undefined>()
  const linked: PublicEventCluster[] = []
  const owner = new Map<number, number>()
  const absorbed = new Set<number>()
  const pending = candidates(unique)
  const models: (PublicEventCluster & { ids: number[] })[] = []
  for (const c of available) {
    const ids = c.members.map(m => m.articleId)
    const existing = models.find(m => sameEvent(m, {title: c.title, ids}))
    if (!existing) models.push({...c, members: [...c.members], ids})
    else {
      existing.members.push(...c.members.filter(m => !existing.ids.includes(m.articleId)))
      existing.ids = existing.members.map(m => m.articleId)
      moved.set(c.id, existing.id)
    }
  }
  for (const group of pending) {
    const isTopic = group.key.startsWith('review:')
    group.members.sort(earliest)
    const ids = group.members.map(a => a.id)
    const matched = models.filter(c => !absorbed.has(c.id) && c.ids.some(id => ids.includes(id) && !owner.has(id))
      && (isTopic ? c.ids.every(id => ids.includes(id)) : documentName(c.title).includes(group.key) || sameEvent(c, { title: group.title, ids })))
    const combined = [...new Set([...ids, ...matched.flatMap(c => c.ids)])]
    const members = combined.filter(id => !owner.has(id)).map(id => byId.get(id)!).sort(earliest)
    let own = 1_000_000 + (members[0] ?? group.members[0]).id
    while (used.has(own)) own += 1_000_000
    if (members.length < 2) {
      if (ids.every(id => owner.get(id) === owner.get(ids[0]))) moved.set(own, owner.get(ids[0]))
      continue
    }
    used.add(own)
    const id = matched[0]?.id ?? own
    for (const c of matched) absorbed.add(c.id)
    for (const old of [own,...matched.map(c => c.id)]) if (old !== id) moved.set(old, id)
    const lead = members.find(a => !(/解读|转发|征求意见|反馈|公示/.test(a.title)) && /印发|发布/.test(a.title))
      ?? members.find(central) ?? members[0]
    for (const a of members) owner.set(a.id, id)
    const latest = members.at(-1)!
    const summary = eventText(lead)
    linked.push({ id, title: redactContacts(group.title), summary: redactContacts(summary),
      tags: inheritTags(members), importanceScore: eventScore(members), latestPublishedAt: latest.publishedAt,
      sourceCount: new Set(members.map(a => a.sourceId)).size, articleCount: members.length,
      members: members.map(a => ({articleId: a.id, role: eventRole(a, lead)})) })
  }
  for (const c of models) {
    if (absorbed.has(c.id)) continue
    const members = c.members.filter(m => !owner.has(m.articleId))
    if (members.length < 2) {
      moved.set(c.id, c.members.map(m => owner.get(m.articleId)).find(Boolean))
      continue
    }
    const rows = members.map(m => byId.get(m.articleId)!).sort(earliest)
    const latest = rows.at(-1)!
    const summary = members.length === c.articleCount && members.length === c.members.length ? c.summary : eventText(latest)
    const { ids, ...cluster } = c
    linked.push({ ...cluster, title: redactContacts(c.title), summary: hasSensitiveContact(summary) ? '' : summary,
      articleCount: members.length, sourceCount: new Set(rows.map(a => a.sourceId)).size, latestPublishedAt: latest.publishedAt,
      members: members.map(m => {
        owner.set(m.articleId, c.id)
        const a = byId.get(m.articleId)!
        const role = allowedEventRoles.has(m.role) ? m.role : '关联发布'
        return { ...m, role: role === '中央原发' && !central(a) ? eventRole(a, rows[0]) : role }
      }) })
  }
  for (const c of linked) moved.delete(c.id)
  for (const [old, id] of moved) if (id && moved.has(id)) moved.set(old, moved.get(id))
  return { clusters: linked, moved }
}
