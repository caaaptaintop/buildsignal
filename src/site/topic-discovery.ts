import type { PublicArticle as Article } from '../contracts/index.js'
import { isModelCallsEnabled } from '../shared/config.js'
import { hasSensitiveContact } from './ai.js'
import { eventRole } from './event-links.js'
import { neighbors } from './topic-neighbors.js'
import { area, central, safe, title, score, type Candidate, type Story } from './topic-story.js'

const national = (a: Article) =>
  central(a) && score(a) >= 88 && /印发|出台|发布/.test(a.title) && !/征求|解读|行业标准|国家标准|名单/.test(a.title)

// 已验收的词继续全库追踪，避免相似度随新稿波动或本机向量服务暂停时旧主题消失。
const tracked = new Set(
  '国有土地上房屋征收 消防审验 城市基础设施配套费征收 行政处罚裁量基准 工程质量检测 工程造价咨询 决策电子投票规则 工程建设项目审批制度改革 预拌混凝土与砂浆 模块化建筑 可再生能源建筑 改造所需产品 瓶装液化石油气 工程基坑监测 闽台乡建乡创 招标代理机构 评标专家 白蚁防治 人才公寓 限额以下'.split(
    ' ',
  ),
)

export async function discover(aa: Article[], topics: Story[]) {
  const mem = new Map<number, Story>()
  for (const t of topics) for (const d of t.sources) if (d.id && !mem.has(d.id)) mem.set(d.id, t)
  const unseen = aa.filter((a) => !mem.has(a.id))
  const skip =
    /惠企利民窗口|能力测评|能力验证结果|考试结果|考试合格|第.场|撤销行政许可|主要材料价格信息|建设科学技术奖|千伏|住房城乡建设系统.*党建|行政处罚决定书|招标公告|招标文件|询价|采购|竞选|流标|招聘|公示|表扬|限期改正|有限公司|专项审计|成绩|试题|竞赛|座谈|培训班|中心组|党组|党支部|政务公开|政府网站|督察|动员会|人事|废止部分|补录|抽签|暂停服务|考务工作|许可证的通告|核查通知书|征集.*专家|体检评估|运动会|宣传活动|验收结果|违法违规典型|调整.*名单|优秀|红黑榜|遴选.*机构|支出绩效|信用修复|比选|专家库|建设通告|企业.*名单/
  const allowed = unseen.filter((a) => !skip.test(title(a)) && !hasSensitiveContact(a.title))
  const norm = (s: string) =>
    s
      .replace(/自由裁量权|裁量权/g, '裁量')
      .replace(/房屋征收与补偿/g, '房屋征收补偿')
      .replace(
        /市政基础设施工程|工程建设地方标准|住房和城乡建设局|住房城乡建设部|住房和城乡建设|住房城乡建设|市住房保障局|省建设厅|住房建设局|城市更新局|市城乡建设局|建设委员会|关于|广州市|北京市|上海市|嘉兴市|天津市|印发|开展|进一步|加强|做好|推进|发布|音频|解读|有关事项|征求意见|通知|全文|示范文本|工作方案|实施意见|相关|公告|政策解答|实施细则|管理办法|管理规定|试行|局部修订|人民政府|高质量发展|行政规范性文件|信息公开|技术规范|意见建议|办公室|信息系统|住房和城乡|工作领导小组|工程建设规范|行业标准|国家标准|技术标准|工作指引|的/g,
        ' ',
      )
  const terms = new Map<string, Set<Article>>()
  if (allowed.length >= 4 && isModelCallsEnabled())
    for (const a of allowed)
      for (const w of norm(title(a)).match(/[一-龥]{4,}/g) ?? [])
        for (let len = 4; len <= Math.min(w.length, 14); len++)
          for (let i = 0; i <= w.length - len; i++) {
            const k = w.slice(i, i + len)
            if (
              /^(?:政处罚|主决策|筑工程|治宣传|月|然资源|化房地产|市|设|行|度|区|和|省|程|发|县|局|厅|部|年|理|划|分|建工|业|施|量|法|造工|新建|管理|调整|管网|规范|优化|全省)|(?:和|建设|发展|实施|工作|服务|技术|项目|制度|工程|专项|安全|管理|施工|试点|通知书|住房|标准|专业|监督|补贴|应用|现场|信息|办理|规划|年度|规定|有关|房屋|部分|建|检|公|评|推|房|基|任|业|管|监|第|企|质|施|设|工|行|法|应|划项|生|领|危|价|人|违|项|省|情|同|发|能|建委|金管|建设厅|市区|地区|设计|清单|规划局|人员|审查|审查验|全市)$|维吾尔|自治区|政府|城乡建设|建筑工程|工程建设$|高质量|建设系统|住建|自然资源|行政执法|限额以下小$|建设行业|有关|本市|市政工程|系统|综合评价|发展改革|农村工作|专业技术|住房保障局|建设标$|城市管理和综合|房屋市政$|电子证照$|技术规程$|规划和自然资|管理和综合|房屋建筑$|公开征集|住建|住房和建设局|科技创新计划项$|级工程师|召开全省|业主.*规则|检查情况$|建筑工地$|造价工程师|印发|建筑市场|建筑行业|行业协会|大赛|技术导则|项目招标|安全生产$|监管工作/.test(
                k,
              )
            )
              continue
            if (!terms.has(k)) terms.set(k, new Set())
            terms.get(k)!.add(a)
          }
  const n = [...terms.values()].some((g) => g.size >= 4 && g.size <= 38)
    ? await neighbors(aa, 'var/topic-cache').catch(() => {
        console.warn('本地语义检索不可用，继续追踪已确认的主题和国家政策')
        return undefined
      })
    : undefined
  const ranked = []
  if (n)
    for (const [k, g] of terms) {
      if (g.size < 4 || g.size > 38) continue
      const ids = new Set([...g].map((a) => a.id))
      const multi = new Set([...g].map(area)).size
      const years = new Set([...g].map((a) => a.publishedAt.slice(0, 4))).size
      const votes = [...g].map((a) => n[a.id].filter((h) => ids.has(h.id) && h.score >= 0.75).length)
      const density = votes.reduce((s, v) => s + Math.min(v, 3), 0) / g.size
      if (density < 0.7 || (multi === 1 && years < 2 && density < 1.6)) continue
      const value = k.length ** 0.85 * Math.log(1 + g.size) * (1 + density * 0.38) * (1 + Math.min(6, multi) * 0.05)
      ranked.push({ k, g: [...g], value })
    }
  const found = ranked.sort((a, b) => b.value - a.value)

  // 含义相同的名称先统一。正式目录的归属优先于相似度。
  const canonical = (k: string) =>
    k
      .replace(/^建设工程消防设计审查验收$/, '消防审验')
      .replace(/^建设工程质量检测$/, '工程质量检测')
      .replace(/^预拌(混凝土|砂浆)$/, '预拌混凝土与砂浆')
      .replace(/工程建设项目审批制度改革试?$/, '工程建设项目审批制度改革')
      .replace(/^处罚裁量基准$/, '行政处罚裁量基准')
  const merge: [RegExp, number, string][] = [
    [/消防审验/, 35, '审查验收与技术服务管理'],
    [/瓶装液化石油气|燃气经营企业从/, 62, '瓶装气配送与经营安全'],
    [/模块化建筑$/, 27, '设计、监理与施工'],
    [/可再生能源建筑/, 34, '可再生能源建筑应用'],
    [/决策电子投票/, 57, '广州 · 业主电子投票'],
    [/评标专家/, 76, '评标专家选聘与管理'],
  ]
  const reject =
    /统计调查|职业资格考试|推进会|比赛|大赛|组织开展.*调研|调研工作|专家的通知|座谈|举办|培训|进展情况|房屋状况说明书|典型案例征集|成果征集|考试工作|工作推进会|暂停.*服务|合同备案注销|评优|招募|招聘|运营维护|服务询价|工作会议/
  const useful = (a: Article) => !reject.test(title(a)) && !/名单|行政处罚决定|公示|废止部分|处罚决定书/.test(title(a))
  const groups = new Map<string, { key: string; mergeAs?: Candidate['mergeAs']; g: Set<Article> }>()
  for (const k of tracked) groups.set(k, { key: k, mergeAs: merge.find(([re]) => re.test(k)), g: new Set() })
  for (const { k, g } of found) {
    // 同一批标题里能还原完整词的，不用截断的片段另建组。
    if (found.some((x) => x.k.length > k.length && x.k.includes(k) && x.g.length === g.length)) continue
    const key = canonical(k)
    const mergeAs = merge.find(([re]) => re.test(key))
    if (
      !mergeAs &&
      (/^(?:城市更新|组织申报|质量验收|(?:建设工程|工程)?竣工验收|地基基础检测|工程监理|安全鉴定)$/.test(key) ||
        !/(?:征收|补偿|基准|检测|咨询|预拌混凝土与砂浆|改革|公寓|机构|监测|防治|乡建乡创|产品|改造|试点|备案|招投标|补贴|设计|维修|评估|贷款|改建|保护|计价|登记|认定|建设标准|考核|审查|更新|资格|资金|保险|审验|限额以下|防水|消防|质量|方案|节能|抗震|审计|验收|申报)$/.test(
          key,
        ))
    )
      continue
    if (!groups.has(key)) groups.set(key, { key, mergeAs, g: new Set() })
    const entry = groups.get(key)!
    for (const a of g) if (useful(a)) entry.g.add(a)
  }
  const candidates = allowed.filter(useful).map((a) => [a, title(a), norm(title(a))] as const)
  const review: Candidate[] = []
  for (const c of groups.values()) {
    const { key, g } = c
    // 在全部历史标题中补回同一事项的短写、转发和地区版本。
    for (const [a, t, s] of candidates)
      if (
        s.includes(key) ||
        t.includes(key) ||
        (key === '消防审验' && /工程消防设计审查|竣工验收消防查验/.test(t)) ||
        (key === '预拌混凝土与砂浆' && /预拌(混凝土|砂浆)/.test(t))
      )
        g.add(a)
    if (g.size < 4 || (!tracked.has(key) && g.size > 35)) continue
    const regions = new Set([...g].map(area))
    const kinds = new Set([...g].map((a) => eventRole(a)))
    const days = new Set([...g].map((a) => a.publishedAt))
    if (
      days.size < 2 ||
      (regions.size < 2 && kinds.size < 2 && ![...g].some((a) => /核验|清算|延长|验收/.test(a.title)))
    )
      continue
    if (
      !c.mergeAs &&
      [...g].filter((a) => /印发|管理|办法|规定|标准|申报|补贴|通知|实施|政策|审查|修订|指南/.test(a.title)).length < 2
    )
      continue
    // 只有通过内容与覆盖检查的候选才有权排除重叠组。
    if (review.some((f) => f.g.filter((a) => g.has(a)).length >= 0.6 * Math.min(g.size, f.g.length))) continue
    if (c.mergeAs && !topics.some((t) => t.id === c.mergeAs![1])) continue
    review.push({
      ...c,
      refs: [],
      g: [...g].sort(
        (a, b) =>
          b.publishedAt.localeCompare(a.publishedAt) || Number(/解读/.test(a.title)) - Number(/解读/.test(b.title)),
      ),
    })
  }

  // 独立国家选题用完整政策名追溯历年关联稿，普通单篇留在动态列表。
  for (const a of allowed.filter(national)) {
    const key = title(a)
      .replace(/^.*?关于(?:印发|发布)/, '')
      .replace(/的通知$/, '')
      .replace(/[《》]/g, '')
    if (key.length < 6 || review.some((c) => c.g.includes(a))) continue
    const g = aa.filter(
      (b) =>
        title(b)
          .replace(/[《》]/g, '')
          .includes(key) || b.bodyParagraphs?.some((s) => s.includes('《' + key + '》')),
    )
    review.push({ key, g, anchor: a, refs: [] })
  }
  const match = (t: string) =>
    t
      .replace(/^(?:【.*?】)?(?:音频[：:]?)?/, '')
      .replace(/[^一-龥0-9]/g, '')
      .replace(/的?政策解读$/, '')
  for (const a of allowed.filter((a) => /解读/.test(a.title))) {
    for (const x of aa) {
      if (!mem.has(x.id)) continue
      const k = match(title(x))
      if (area(a) !== area(x) || k.length < 12 || !match(title(a)).includes(k) || review.some((c) => c.g.includes(a)))
        continue
      const target = mem.get(x.id)!
      const s = target.sections.find((s) => s.items.some((i) => i.id === x.id))
      if (s) review.push({ key: k, g: [a], mergeAs: [null, target.id, s.name], refs: [] })
      break
    }
  }
  // 只连到能定位版本的原件。重名时用文首发文字号消歧，不用发布日期猜版本。
  const bare = (s: string) => s.replace(/[《》<>〈〉]/g, '')
  const signed = (a: Article) => safe(a.bodyParagraphs?.[0] ?? '').match(/^[一-龥]{2,10}〔\d{4}〕\d+号$/)?.[0]
  const originals = aa.filter(
    (a) => !hasSensitiveContact(a.title) && !/解读|废止|延长|修订|征求意见|意见稿|政策问答|公示/.test(title(a)),
  )
  const names = new Map(originals.map((a) => [a, bare(title(a))]))

  for (const c of review) {
    const refs = c.refs
    for (const a of c.g) {
      if (/解读|征求意见|意见稿/.test(title(a))) continue
      const body = (a.bodyParagraphs ?? []).map(safe).join('\n')
      for (const [, raw, num, tail] of body.matchAll(
        /《([^《》\n]{9,70})》(?:[（(]([一-龥]{2,10}〔\d{4}〕\d+号)[）)])?([^。；，\n]{0,18})/g,
      )) {
        const name = bare(raw)
        const candidates = originals.filter((b) => {
          if (b.publishedAt >= a.publishedAt || (area(a) !== area(b) && !c.g.includes(b))) return false
          const t = names.get(b)!
          return (
            t === name ||
            t.endsWith('印发' + name + '的通知') ||
            t.endsWith('发布' + name + '的通知') ||
            (c.g.includes(b) &&
              (t.endsWith('转发' + name + '的通知') ||
                (t.startsWith('关于') && name.endsWith(t) && area(a) === area(b))))
          )
        })
        const exact = num ? candidates.filter((b) => signed(b) === num) : []
        const matches = exact.length
          ? exact
          : candidates.filter((b) => !num || (!signed(b) && c.g.includes(b) && candidates.length === 1))
        if (matches.length !== 1) continue
        const b = matches[0]
        const action =
          /^(?:同时|即行|自即日起)?废止/.test(tail) || title(a).includes('废止《' + name + '》')
            ? '废止'
            : /^有效期延长/.test(tail)
              ? '续期'
              : /^(?:进行了|进行)?修订/.test(tail)
                ? '修订'
                : '引用'
        if (action === '引用' && bare(title(a)).includes(name)) continue
        if (!c.g.includes(b)) {
          if (action === '引用' || area(a) !== area(b) || mem.has(b.id) || !allowed.includes(b)) continue
          c.g.push(b)
        }
        const prior = refs.find((x) => x.from === a.id && x.to === b.id)
        if (!prior) refs.push({ from: a.id, to: b.id, action })
        else if (action !== '引用') prior.action = action
      }
    }
    c.g.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
  }

  return review
}
