import type { PublicArticle as Article } from '../contracts/index.js'
import { hasSensitiveContact } from './ai.js'
import { title, type Story, type Point } from './topic-story.js'

const month = (d: string) => d.slice(0, 4) + '年' + Number(d.slice(5, 7)) + '月'
const clean = (s: string) => s.replace(/\s+/g, '').replace(/。$/, '')
const digits = (s: string) => s.match(/\d+(?:\.\d+)?/g) ?? []

// 只对能辨认的句式缩写。触发条件、征求意见和生效日期随原句保留。
function clause(p: Point, by: Map<number, Article>) {
  const a = by.get(p.id)!,
    h = title(a),
    loc = p.area
  const s = clean(p.text)
  const body = (a.bodyParagraphs ?? []).join('\n').replace(/[ \t]/g, '')
  const issue = h.replace(/^.*?关于(?:印发|发布|转发|做好|明确|进一步明确)?/, '').replace(/的(?:通知|公告|通告)$/, '')
  const dated = month(p.date) + '，' + loc
  const extend = body.match(/现将([^。，\n]{4,42}截止时间)延长至(\d{4}年\d+月\d+日(?:\d+:\d+)?)/)
  if (extend && /延长/.test(h)) return loc + '将' + extend[1] + '延长至' + extend[2]
  if (p.role === '征求意见') {
    const subject = h.match(/《(?:关于规范)?([^《》]+?)(?:[（(](?:修订)?征求意见稿[）)])?》/)?.[1] ?? ''
    const end = s.match(/(?:反馈截止至?|公示期至|征集期为[^。；，]+至)(\d{4}年\d+月\d+日)/)?.[1]
    if (subject && !/征求|意见稿/.test(subject)) {
      const topic = subject.endsWith('的通知')
        ? subject.replace(/^全省/, '').slice(0, -3)
        : subject.startsWith(loc)
          ? subject.slice(loc.length).replace(/^[市省]/, '')
          : subject
      const what = h.includes('修订') ? (h.includes('国家标准') ? '国家标准' : '') + '《' + subject + '》修订稿' : topic
      return loc + '就' + what + '公开征求意见' + (end ? '，反馈截至' + end : '')
    }
    return s
  }
  const check = s.match(/共抽查([^，。；]+)，.*?(实际入企检查\d+家).*?下达(整改通知书\d+份)/)
  if (check) return loc + '抽查' + check[1] + '，' + check[2] + '，下达' + check[3]
  if (p.role === '限期整改' && /应当自.*完成整改/.test(s))
    return loc + '要求' + s.replace(/^依据[^，]+，/, '').replace('应当自本通知', '自通知')
  const term = s.match(/有效期延长(\d+年)/)
  if (term && p.role === '政策续期')
    return dated + '将' + issue.replace(/^延长|有效期$/g, '') + '的有效期延长' + term[1]
  if (p.role === '文件废止') return dated + '废止' + issue.replace(/^废止/, '').replace(/（[^（）]+号）$/, '')
  if (p.role === '政策修订' && issue.startsWith('修订')) return dated + issue
  if (p.role === '清算准备' && s.includes('纳入'))
    return s.split('；')[0].replace('在截止时间前上报的', '按时上报的').replace('纳入到清算订单范围中', '纳入清算范围')
  if (p.role === '补贴清算' && s.includes('清算期间'))
    return s
      .slice(s.indexOf('清算期间'))
      .replace('清算期间发现不符合规定的补贴申请予以核减', '清算时，对不符合规定的补贴申请予以核减')
  if (p.role === '申请核验' && s.includes('截止时间'))
    return (
      loc +
      '规定，' +
      s
        .split('，')[0]
        .replace(
          '商家活动补贴申请资料（含发票和物流信息）提交截止时间原则上为',
          '商家提交补贴申请材料的截止时间原则上为',
        )
    )
  if (p.role === '信息登记' && s.startsWith('每年组织')) return loc + s.split('，')[0]
  if (p.role === '信用管理' && issue.startsWith('公布'))
    return loc + issue.replace(/的通报$/, '').replace(loc + '省', '')
  if (p.role === '检查结果' && s.includes('被抽查的')) return loc + '通报，' + s.slice(s.indexOf('被抽查的'))
  if (p.role === '事项清单' && issue.startsWith('更新发布')) return dated + issue
  if (p.role === '技术要求' && s.startsWith('《') && s.includes('已获批')) return s.replace(/，统一编号为[^，]+/, '')
  if (p.role === '技术要求' && /转发/.test(h)) return dated + '转发' + issue
  if (p.role === '政策发布' && !p.excerpt && h.includes('印发')) {
    const fields = [...body.matchAll(/--([一-龥]{2,16})领域/g)].map((m) => m[1])
    return loc + '印发《' + s + '》' + (fields.length > 1 ? '，涉及' + fields.join('、') + '等领域' : '')
  }
  if (!p.excerpt && h.includes('印发') && !h.includes('解读')) return dated + '印发《' + s + '》'
  if (!p.excerpt && p.role === '官方解读') {
    const part = body.match(/将部分可以局部划分分摊责任的([^，。]+)等共用部位给予明确/)
    if (part) return loc + '在政策解读中明确，部分' + part[1] + '等共用部位可以局部划分分摊责任'
  }
  if (!p.excerpt) return ''
  if (s.startsWith(loc) && s.includes('计划引入')) return month(p.date) + '，' + loc + s.slice(s.indexOf('计划引入'))
  if (s.includes('一经上传')) return month(p.date) + '的通知明确，' + s.split('，确保')[0]
  if (s.startsWith(loc) && s.includes('政策，取消')) return month(p.date) + '，' + s.split('，').slice(0, 2).join('，')
  if (s.includes('原则上须') && s.includes('明确')) return dated + '明确，' + s.split('明确').at(-1)
  if (s.endsWith('政策解读')) return ''
  if (s.includes('拟在') && s.includes('要求：')) return dated + '明确，' + s.split('要求：').at(-1)
  const scope = s.match(/^对按照(.+?)需要进行消防设计的(.+?)，实行建设工程消防设计审查验收制度，由(.+)负责办理$/)
  if (scope) return loc + '明确，' + scope[2] + '按' + scope[1] + '需要进行消防设计的，由' + scope[3] + '办理消防审验'
  const refund = s.match(
    /^(建设单位应当在竣工联合验收阶段).*?按照办理施工许可证前(首次缴费时适用的政策).*?(办理“多退少补”手续)/,
  )
  if (refund) return dated + '明确，' + refund[1] + '按' + refund[2] + refund[3]
  const approval = s.match(/^([^，]+)应确保[^，]+，并经([^，]+)审定签字后方可使用/)
  if (approval) return loc + '要求，' + approval[1] + '须经' + approval[2] + '审定签字后方可使用'
  if (s.startsWith('根据我市'))
    return (
      dated +
      '规定，' +
      s.replace(/^根据我市[^，]+，/, '').replace('按照缴费通知向建设项目对应的征收机构及时', '按缴费通知')
    )
  if (s.startsWith('依据')) return loc + '明确，' + s
  if (s.startsWith('截至')) return loc + '通报，' + s
  if (s.startsWith('被征收人') && s.includes('复核评估'))
    return loc + '规定，' + s.replace('应当自', '须自').replace('内，向', '内向')
  if (s.startsWith('征收住宅房屋') && s.includes('不得低于'))
    return loc + '规定的住宅房屋价值补偿' + s.slice(s.indexOf('不得低于'))
  if (s.startsWith('鼓励')) return loc + s.split('，')[0]
  if (s.startsWith('全市')) return loc + '规定，' + s.slice(2)
  if (s.startsWith('为') && s.includes('，各地')) return loc + '通报，' + s.split('，').slice(1).join('，')
  if (s.startsWith('按照国家有关规定，'))
    return (
      loc +
      '规定，' +
      s
        .slice('按照国家有关规定，'.length)
        .replace('未及时上传无犯罪记录证明或已上传但超出有效期的', '未及时上传无犯罪记录证明或证明已过期的')
        .replace('待评标专家上传有效的无犯罪记录证明并通过审核后再恢复其评标资格', '补传有效证明并通过审核后恢复资格')
    )
  if (s.includes('应当') || s.includes('不得') || s.startsWith('新建建筑'))
    return loc + '明确，' + s.replace(/，确保[^，]+$/, '')
  return s.includes(loc) || s.includes('住房城乡建设部') ? s : loc + '明确，' + s
}

// 同地按发布顺序串联。异地材料并列，只有明确的引文关系才写续期、替代或修订。
export function summarize(t: Story, by: Map<number, Article>, anchor?: Article) {
  const pts = t.points
  if (anchor) {
    if (!/规划/.test(title(anchor))) return
    const s = t.intro || ''
    const goals = s
      .split('：')[1]
      ?.split('；')
      .filter((x) => /累计/.test(x))
    const line = goals?.length >= 2 ? '规划提出，' + goals.slice(0, 2).join('，') + '。' : s.split('。')[0] + '。'
    if (/\d/.test(line) && line.length < 110 && !hasSensitiveContact(line)) return { text: line, ids: [anchor.id] }
    return
  }
  if (!pts || !t.added || !t.refs) return
  const recent = pts.find((p) => p.id === t.added![0])
  if (!recent) return
  const same = pts.filter((p) => p.area === recent.area)
  const rev = t.refs.find((r) => r.from === recent.id && r.action !== '引用')
  const old = rev && by.get(rev.to)
  const previous = old ? title(old) : ''
  let ids: number[] = [],
    text = ''
  if (old && rev?.action === '废止' && recent.role !== '文件废止') {
    const oldName = previous.replace(/^.*?关于(?:印发)?/, '').replace(/的通知$/, '')
    const when = month(recent.date)
    const replaced = previous === title(by.get(recent.id)!)
    const retired =
      '同时废止了' + month(old.publishedAt) + '发布的' + (replaced ? '同名文件' : '《' + previous + '》') + '。'
    const current = clause(recent, by)
      .replace(recent.area + '规定，', '')
      .replace(recent.area + '明确，', '')
    if (!current) return
    text =
      when +
      '，' +
      recent.area +
      (replaced ? '发布新版《' + oldName + '》，' + retired + current : '规定，' + current + '。该通知' + retired)
    ids = [recent.id, rev.to]
  } else if (old && rev?.action === '修订' && previous.endsWith('实施意见')) {
    const application = pts.find(
      (p) => p.role === '项目申报' && t.refs!.some((r) => r.from === p.id && r.to === old.id),
    )
    text = month(old.publishedAt) + '，' + recent.area + '发布《' + previous + '》。'
    if (application) text += month(application.date) + '，' + clause(application, by).split('，')[0] + '。'
    text += month(recent.date) + '，' + recent.area + '修订了这份实施意见。'
    ids = [old.id, ...(application ? [application.id] : []), recent.id]
  } else {
    const candidates = same.length > 1 ? same.sort((a, b) => a.date.localeCompare(b.date)) : pts
    const lines = candidates.map((p) => ({ id: p.id, s: clause(p, by) })).filter((x) => x.s && x.s.length <= 104)
    if (lines.length === 3 && lines.map((x) => x.s).join('').length > 134) lines.splice(same.length > 1 ? 0 : 2, 1)
    ids = lines.map((x) => x.id)
    if (ids.length < Math.min(2, pts.length)) return
    if (old && rev?.action === '续期' && ids.includes(rev.to) && previous.endsWith('管理办法的通知')) {
      const name = previous
        .split('印发')
        .at(-1)!
        .replace(/的通知$/, '')
      const last = lines.find((l) => l.id === recent.id)
      if (last && name) last.s = last.s.replace(name + '的有效期', '该办法的有效期')
    }
    text = lines.map((x) => x.s).join('。')
  }
  if (!text.endsWith('。')) text += '。'
  if (!ids.includes(recent.id) || text.length > 155) return
  const evidence = ids.map((id) => by.get(id)!)
  const source = evidence
    .map((a) => [month(a.publishedAt), a.title, a.ai?.summary, ...(a.bodyParagraphs ?? [])].join(' '))
    .join(' ')
  const numbers = new Set(digits(source))
  if (!digits(text).every((d) => numbers.has(d)) || hasSensitiveContact(text)) return
  if ((text.match(/《/g) || []).length !== (text.match(/》/g) || []).length) return
  return { text, ids }
}
