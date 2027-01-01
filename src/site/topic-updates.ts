import type { PublicArticle as Article } from '../contracts/index.js'
import { hash } from '../ai/types.js'
import { documentNumbers } from '../shared/event-groups.js'
import { cleanAiText, hasSensitiveContact, redactContacts } from './ai.js'
import { eventRole, eventText } from './event-links.js'
import { area, central, score, title, type Candidate, type Point, type Reference, type Story } from './topic-story.js'
import { discover } from './topic-discovery.js'
import { summarize } from './topic-lead.js'

const label = (a: Article) => (central(a) ? '住建部' : area(a))
const uniq = <T>(x: T[]) => [...new Set(x)]
const field = (k: string) =>
  /基础设施建设|乡建|市政设施/.test(k)
    ? '城乡建设与市政'
    : /房屋征收|公寓|改造所需|住房/.test(k)
      ? '住房与房地产'
      : /混凝土|检测|限额|监测|白蚁/.test(k)
        ? '质量与施工安全'
        : '建筑市场与审批'
const groups: [RegExp, string][] = [
  [/国家标准|行业标准|技术规范|技术导则|技术标准/, '标准与技术要求'],
  [/试验|参数清单|检测委托|委托质量检测|指导手册|操作规程/, '委托与检测流程'],
  [/信用|记分|打分|违法违规/, '信用与记分'],
  [/抽查|检查|专项整治|核查|整改|规范提升/, '监督检查与整改'],
  [/资质|人员变更|信息登记|进疆|信息库|备案工作/, '准入与登记'],
  [/废止|延长|延续/, '废止与续期'],
  [/征求|意见稿/, '公开征求意见'],
  [/听证|合同示范/, '听证与协议'],
  [/评估工作/, '评估与复核'],
  [/补偿标准|补偿和临时安置/, '补偿与安置'],
  [/改造.*清算/, '补贴清算'],
  [/申请核验/, '申请核验'],
  [/奖补|申报指引/, '项目申报与奖补'],
  [/绿色生产/, '绿色生产'],
  [/实时监管|归集|智能化/, '数据归集与监管'],
  [/修订|修改|调整部分|部分条款/, '政策修订'],
  [/质量管理|安全管理/, '质量安全管理'],
  [/施工许可|联合验收/, '施工许可与验收'],
  [/试点|承诺制|特殊环节|优化营商/, '办理流程调整'],
]
function branch(a: Article, c: Candidate) {
  const t = title(a)
  if (/裁量/.test(c.key))
    return /征求/.test(t)
      ? '公开征求意见'
      : /条例/.test(t)
        ? '专项条例配套'
        : /部分条款|调整|修订/.test(t)
          ? '条款调整'
          : '各地裁量基准'
  if (/审批制度/.test(c.key)) return /试点工作领导/.test(t) ? label(a) + ' · 审批环节与信用监管' : '地方改革方案与进展'
  if (/清算有关事项/.test(t)) return '清算准备'
  if (/延长.*有效期/.test(t) && !c.mergeAs) return '政策续期'
  if (c.anchor) return title(a).includes(c.key) ? '规划发布' : '政策背景'
  if (c.mergeAs) {
    if (/竣工验收消防查验/.test(t)) return '竣工验收消防查验'
    if (/消防/.test(c.key) && /铁路|变配电/.test(t)) return '铁路与变配电工程'
    return c.mergeAs[2]
  }
  if (c.g.length <= 7 && uniq(c.g.map(label)).length > 1 && !/招标代理/.test(c.key)) return label(a)
  return groups.find(([re]) => re.test(t))?.[1] ?? '政策依据与实施'
}
const short = (a: Article) =>
  title(a)
    .replace(/^[^《》]{0,55}关于(?=.{9})/, '')
    .replace(/^(印发|发布)《([^》]+)》的通知$/, '$2')
    .replace(/^(印发|发布)(.*)的通知$/, '$2')
const valid = (s: string) =>
  s &&
  s.length <= 145 &&
  !/未提供|附件|网址|原文未|暂无|正文仅|联系方式|联系人|工作电话|邮箱|收件|无法|详见|二维码|扫描件|https?:|未取得|未获取|未披露|未提及|清单见/.test(
    s,
  ) &&
  !hasSensitiveContact(s)
const trim = (s: string) =>
  s
    .replace(
      /^(?:第[一二三四五六七八九十百]+条|[一二三四五六七八九十]+、|（[一二三四五六七八九十0-9]+）|\d+[.、．])\s*/,
      '',
    )
    .replace(/^[^。]{2,12}。(?=依据|根据|按照)/, '')
const sentence = (a: Article) => {
  const summary = cleanAiText(a.ai?.summary || '').split(/(?<=。)/)[0]
  if (valid(summary) && summary.endsWith('。')) return summary
  const first = cleanAiText(eventText(a))
  if (valid(first) && !/^为|^各|^根据|^依据|^现|^按照|^关于|^请|^一、/.test(first)) return trim(first)
  return ''
}
const stages: [RegExp, string][] = [
  [/专家.*申报/, '专家申报'],
  [/无犯罪记录/, '资格核验'],
  [/清算有关事项/, '清算准备'],
  [/监理工作/, '施工监理'],
  [/设计管理要求/, '设计要求'],
  [/实时监管/, '数据监管'],
  [/征求|意见稿/, '征求意见'],
  [/废止/, '文件废止'],
  [/延长.*有效期/, '政策续期'],
  [/抽查情况|检查情况/, '检查结果'],
  [/整改/, '限期整改'],
  [/核验/, '申请核验'],
  [/清算/, '补贴清算'],
  [/评估工作/, '评估复核'],
  [/征收补偿标准/, '补偿标准'],
  [/变配电/, '变配电工程'],
  [/脚手架/, '脚手架管理'],
  [/信用|诚信/, '信用管理'],
  [/清单/, '事项清单'],
  [/施工许可/, '施工许可'],
  [/备案/, '备案管理'],
  [/登记/, '信息登记'],
  [/申报/, '项目申报'],
  [/归集/, '数据归集'],
  [/修订/, '政策修订'],
  [/实施意见/, '实施意见'],
  [/标准|技术|导则|指南/, '技术要求'],
  [/检查|抽查/, '监督检查'],
  [/质量管理/, '质量管理'],
]
const stage = (a: Article) =>
  stages.find(([re]) => re.test(title(a)))?.[1] ?? eventRole(a).replace('关联发布', '相关规定')
const compact = (s: string) => s.replace(/\s+/g, '')
function detail(a: Article) {
  const role = stage(a)
  const first = cleanAiText(a.ai?.summary || '').split(/(?<=。)/)[0]
  if (
    valid(first) &&
    first.endsWith('。') &&
    /自.*施行.*有效期|项目申报|备案工作要求/.test(first) &&
    !/配套费/.test(first)
  )
    return first
  if (valid(first) && first.length <= 102 && first.endsWith('。') && /征求|废止/.test(role)) return first
  if (/征求|废止/.test(role)) return ''
  const choices = []
  for (const p of a.bodyParagraphs ?? []) {
    for (const raw of compact(p).split(/(?<=。)/)) {
      const s = trim(raw)
      if (
        !valid(s) ||
        s.length > 95 ||
        s.length < 18 ||
        !s.endsWith('。') ||
        /[:：]|^(?:为|特此|现将|请|我局|上述|其中|同时|此外|其余|三是|二是|一是|本办法自|本通知自|第|各有关)|贯彻执行|以下简称|旧版|废止|征求意见|反馈意见|解释权|予以印发|见下|《办法》|《规定》|本条|此项|本款|参见|[0-9]{6}|\*|〔.*号.*〔/.test(
          s,
        )
      )
        continue
      let weight = 0
      if (
        /不得|必须|应当|不低于|不少于|应在|实行|严禁|禁止|不超过|一律|应于|方可|不予|延长|有效期|负责办理|纳入|完成整改|共抽查|提交截止/.test(
          s,
        )
      )
        weight += 3
      if (/\d+(?:个?月内|家|份|元|万|%|％|个工作日|年内|平方米)|[一二三四五六七八九十]+日内/.test(s)) weight += 3
      if (
        /复核评估|补偿.{1,10}不得低于|有效期延长|共抽查|整改通知书|一律禁止|属地.*负责办理|重新核定|提交截止时间|清算以|纳入到清算/.test(
          s,
        )
      )
        weight += 6
      if (s.includes(role.slice(0, 2)) || s.includes(role.slice(-2))) weight += 1
      if (/本办法|本规定|本细则|本通知/.test(s) && !/印发之日/.test(s)) weight -= 2
      if (weight >= 3) choices.push({ s, weight })
    }
  }
  const best = choices.sort((a, b) => b.weight - a.weight)[0]
  if (best && best.weight >= 6) return best.s
  if (valid(first) && first.length <= 96 && first.endsWith('。') && !/^(本|该|自|根据|依据)/.test(first)) return first
  return best?.s || ''
}
function highlights(g: Article[], refs: Reference[]) {
  const points: Point[] = []
  for (const a of g) {
    if (
      refs.some((r) => r.action === '废止' && r.to === a.id) ||
      points.some((p) => p.date === a.publishedAt && p.area === label(a))
    )
      continue
    let text = detail(a)
    if (text && ![a.ai?.summary ?? '', ...(a.bodyParagraphs ?? [])].some((s) => compact(s).includes(compact(text))))
      text = ''
    points.push({
      id: a.id,
      date: a.publishedAt,
      area: label(a),
      role: stage(a),
      text: text || short(a),
      excerpt: !!text,
    })
  }
  const chosen = [points[0]]
  const oneArea = uniq(g.map(label)).length === 1
  for (const p of points.slice(1)) {
    if (chosen.length === 3) break
    if (!p.excerpt && !/文件废止|征求意见|备案管理/.test(p.role)) continue
    if (chosen.some((x) => x.text === p.text || (x.role === p.role && (x.area === p.area || !p.excerpt)))) continue
    chosen.push(p)
  }
  return oneArea ? chosen.reverse() : chosen
}
function add(t: Story, a: Article, c: Candidate) {
  if (t.sources.some((d) => d.url === a.originalUrl)) return
  const name = branch(a, c)
  let s = t.sections.find((s) => s.name === name)
  if (!s) {
    s = { name, items: [] }
    t.sections.push(s)
  }
  const role =
    /废止/.test(a.title) && !/解读/.test(a.title) ? '废止' : /抽查情况/.test(a.title) ? '抽查通报' : eventRole(a)
  const item = {
    id: a.id,
    date: a.publishedAt,
    title: short(a),
    text: sentence(a),
    role: role === '关联发布' ? '' : role,
  }
  s.items.push(item)
  t.sources.push({
    id: a.id,
    date: a.publishedAt,
    source: a.sourceShortName,
    title: redactContacts(a.title),
    url: a.originalUrl,
    numbers: uniq(documentNumbers(a.title + ' ' + (a.bodyParagraphs ?? []).join(' '))),
  })
}
export async function extendTopics(articles: Article[], topics: Story[]) {
  const aa = articles.filter(
    (a) => !a.readingLimit && /^https?:\/\//.test(a.originalUrl) && !hasSensitiveContact(a.title),
  )
  const by = new Map(aa.map((a) => [a.id, a]))
  const review = await discover(aa, topics)
  const now = Date.parse(
    aa
      .map((a) => a.publishedAt)
      .sort()
      .at(-1) ?? '',
  )

  for (const c of review) {
    const { key, mergeAs, anchor } = c
    const old = mergeAs ? topics.find((t) => t.id === mergeAs[1]) : null
    const seen = new Set(old?.sources.map((d) => d.url))
    const g = c.g.filter((a) => !seen.has(a.originalUrl) && seen.add(a.originalUrl))
    if (!g.length || (!old && !anchor && g.length < 4)) continue
    const regions = uniq(g.map(label))
    const prefix =
      !/^闽台/.test(key) && regions.length === 1 && regions[0] !== '住建部' && !key.startsWith(regions[0])
        ? regions[0]
        : ''
    const name = key
      .replace(/^改造所需产品$/, '旧房装修与厨卫改造补贴')
      .replace(/^限额以下$/, '限额以下小型工程安全管理')
    const t: Story = old ?? {
      id: 1000 + parseInt(hash(key).slice(0, 8), 16),
      title: prefix + name,
      sections: [],
      sources: [],
      field: field(key),
      verified: false,
      table: undefined,
      revision: '',
      intro: '',
      latest: '',
      date: '',
    }
    if (!old) {
      if (topics.some((x) => x.id === t.id)) continue
      topics.push(t)
    }
    t.national = !!anchor
    t.added = [...g.map((a) => a.id), ...(t.added ?? [])]

    for (const a of [...g].reverse()) add(t, a, c)

    for (const s of t.sections)
      s.items.sort(
        (a, b) => a.date.localeCompare(b.date) || Number(a.role === '官方解读') - Number(b.role === '官方解读'),
      )
    t.sources.sort(
      (a, b) => b.date.localeCompare(a.date) || Number(/解读/.test(a.title)) - Number(/解读/.test(b.title)),
    )
    if (!old && g.length < 6 && !anchor) t.sections.sort((a, b) => a.items[0].date.localeCompare(b.items[0].date))
    else if (old)
      t.sections.sort(
        (a, b) =>
          Number(b.items.some((i) => t.added!.includes(i.id))) - Number(a.items.some((i) => t.added!.includes(i.id))),
      )
    else
      t.sections.sort(
        (a, b) =>
          Number(b.name === '政策依据与实施') - Number(a.name === '政策依据与实施') ||
          b.items.at(-1)!.date.localeCompare(a.items.at(-1)!.date),
      )
    const latest = by.get(t.sources[0].id) ?? g[0]
    if (!old && !anchor) {
      const action = [
        '资质',
        '评估',
        '补偿',
        '核验',
        '清算',
        '数据归集',
        '施工许可',
        '联合验收',
        '登记',
        '申报',
        '奖补',
        '抽查',
        '安全管理',
        '绿色生产',
        '备案',
        '技术规范',
        '信用监管',
        '续期',
        '修订',
        '信用',
        '检查',
      ]
      const words = g.map((a) => title(a).replace(/延长.*有效期/, '续期')).join(' ')
      const actions = action.filter((k) => words.includes(k) && !name.includes(k)).slice(0, 2)
      if (actions.length === 2)
        t.title +=
          (actions.includes('施工许可') ? '如何衔接' : '的') +
          actions
            .map(
              (x) =>
                (
                  ({
                    资质: '资质管理',
                    抽查: '监督抽查',
                    登记: '登记管理',
                    信用: '信用监管',
                    检查: '执业检查',
                    备案: '备案管理',
                  }) as Record<string, string>
                )[x] ?? x,
            )
            .join('与')
      else if (actions.length && /续期/.test(actions[0]) && /管理办法/.test(words)) t.title += '管理办法的出台与续期'
      else if (actions.length && /登记|归集/.test(actions[0])) t.title += actions[0] + '与监管'
    }
    if (anchor) {
      t.latest = sentence(anchor)
      t.intro = cleanAiText(anchor.ai?.summary ?? '').slice(t.latest.length)
    } else {
      const ids = new Set(t.added)
      t.refs = [...c.refs.filter((r) => ids.has(r.from) && ids.has(r.to)), ...(t.refs ?? [])]
      const added = t.added.map((id) => by.get(id)!).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
      t.added = added.map((a) => a.id)
      t.points = highlights(added, t.refs)
      const p = t.points.find((p) => p.id === t.added![0])!
      t.showCurrent = !!old && latest.publishedAt <= t.date
      if (!t.showCurrent) {
        t.latest =
          (p.text.startsWith(p.area) || (central(latest) && p.text.startsWith('住房城乡建设部'))
            ? ''
            : p.area + ' · ') + p.text
        t.intro = ''
      }
    }
    t.lead = summarize(t, by, anchor)
    t.date = t.sources[0].date
  }
  for (const t of topics) {
    const age = (now - Date.parse(t.date)) / 86400000
    const impact = Math.max(...t.sources.map((s) => (by.has(s.id) ? Math.min(95, score(by.get(s.id)!)) : 0)))
    t.rank = Math.round(
      impact * 0.33 +
        Math.min(9, new Set(t.sources.map((s) => s.source)).size) * 3 +
        Math.min(13, t.sources.length) +
        45 * Math.exp(-age / 48) +
        (t.national ? 14 : 0),
    )
  }
}
