import { expect, it } from 'vitest'
import { grounded, legalTags, validateEnrichment } from '../../src/ai/enrich.js'
import { validGroups, type L2Candidate } from '../../src/ai/cluster.js'
import { validBrief } from '../../src/ai/daily-brief.js'
import { beijingDay, domainTags } from '../../src/ai/types.js'
import { redundantEvents, sameEvent } from '../../src/shared/event-groups.js'
import { article as a, writing as result } from './fixtures.js'

const articles: L2Candidate[] = Array.from({ length: 6 }, (_, i) => ({
  id: i + 1, source: i % 2 ? '乙' : '甲', date: '2026-12-0' + (i + 1),
  title: '试点标准征求意见', summary: '政策公开征求意见。', tags: ['智能建造'], score: 70 + i, topic: '试点标准'
}))
const story = (id: number) => ({ title: '试点' + id, summary: '政策公开征求意见。', articleIds: [id, 999], clusterIds: [999] })

it('领域标签去重并过滤公文类型与原始栏目', () => {
  expect(new Set(domainTags).size).toBe(14)
  expect(legalTags(['安全生产', '质量安全', '质量安全', '标准规范', '未知'])).toEqual(['质量安全'])
  expect(legalTags(['征求意见', '政策法规'])).toEqual([])
})
it.each([['summary', '文'.repeat(381)], ['keyPoints', ['一']], ['keyPoints', ['一', ' ']], ['keyPoints', ['一', '一']],
['keyPoints', ['一', '文'.repeat(321)]], ['keyPoints', ['1', '2', '3', '4', '5', '6']],
['summary', '依建标〔2026〕8号办理'], ['eventTopicKey', '自2026年12月1日起执行'], ['summary', '按第三条办理。'],
['summary', '按GB50016-2014实施。']])('拒绝不合规或缺少证据的 %s', (field, value) => {
  expect(() => validateEnrichment(a, { ...result, [field]: value })).toThrow()
})
it('正文和附件正文都作为证据，摘要允许 260 字且要点允许 5 条各 220 字', () => {
  const line = '建标〔2026〕8号第三条，2026年12月1日起施行。'
  expect(validateEnrichment(a, { ...result, summary: line }, line).summary).toBe(line)
  expect(validateEnrichment({ ...a, bodyParagraphs: [line] }, { ...result, summary: line }).summary).toBe(line)
  expect(validateEnrichment(a, { ...result, summary: '文'.repeat(260),
    keyPoints: ['甲', '乙', '丙', '丁', '戊'].map(s => s.repeat(220)) }).keyPoints).toHaveLength(5)
  expect(beijingDay(new Date('2026-12-01T16:00:00Z'))).toBe('2026-12-02')
})
it('Gemini 扫描 PDF 放宽文号和日期核验，仍拒绝邮箱、无证据条款及超长输出', () => {
  const summary = '建标〔2026〕8号于2026年12月1日发布。'
  expect(validateEnrichment(a, { ...result, summary }, '', true).summary).toBe(summary)
  expect(() => validateEnrichment(a, { ...result, summary })).toThrow('ungrounded')
  expect(() => validateEnrichment(a, { ...result, summary: '联系 writer＠example.com。' }, '', true)).toThrow('private_email')
  expect(() => validateEnrichment(a, { ...result, summary: '咨询电话：13800001234。' }, '', true)).toThrow('private_contact')
  expect(() => validateEnrichment(a, { ...result, summary: '依据第一条。' }, '', true)).toThrow('ungrounded')
  expect(() => validateEnrichment(a, { ...result, summary: '文'.repeat(381) }, '', true)).toThrow('invalid_output')
})
it('组内去重，剔除虚构编号、单篇、同源组，来源数与最新日期取自实际成员', () => {
  const group = (ids: number[]) => ({ title: '试点', summary: '征求意见。', articleIds: ids, tags: [] })
  const groups = validGroups({ groups: [group([100, 1]), group([1, 3]), group([2, 1, 1, 999]), group([1, 2]), group([3, 4])] }, articles)
  expect(groups).toHaveLength(2)
  expect(groups[0]).toMatchObject({ ids: [1, 2], sourceCount: 2, latest: '2026-12-02', score: 71 })
  expect(validGroups({ groups: [group([1, 2])] }, articles)[0].key).toBe(groups[0].key)
})

it.each([
  ['严格子集，即使标题有改写', [181,182,187,932], [181,187,932], '申报验收', '目标项目申报和验收', true],
  ['共享较小组的三分之二，即使标题不同', [1,2,3,4], [2,3,5], '初审公告', '工程验收', true],
  ['重叠偏低但规范化标题包含', [1,2,3,4,5,6,7], [1,2,8,9], '建筑新技术应用工程（目标项目）', '建筑新技术应用工程', true],
  ['重叠偏低但标题双字相似', [1,2,3,4], [1,2,5,6], '江苏新技术应用工程申报验收', '江苏新技术应用工程办理结果', true],
  ['重叠偏低且标题不同', [1,2,3,4], [1,2,5,6], '住房保障计划', '供暖技术标准', false],
  ['只共享一篇，即使标题一致', [1,2,3], [1,4,5], '试点项目', '试点项目', false],
  ['只共享一篇但题名写明同一份文件', [1,2], [1,3], '《历史建筑保护“十五五”规划（试行）》发布', '两部门解读《历史建筑保护“十五五”规划》', true],
] as const)('事件判定覆盖%s', (_why, left, right, a, b, expected) => {
  const pair = [{ title: a, ids: left }, { title: b, ids: right }] as const
  expect(sameEvent(...pair)).toBe(expected)
  expect(sameEvent(pair[1], pair[0])).toBe(expected)
})

it('归组代表按成员数、最新日期和 ID 依次择优', () => {
  const group = (id: number, latestPublishedAt: string, ids: number[]) => ({ id, latestPublishedAt, ids, title: '试点项目' })
  expect(redundantEvents([
    group(4, '2026-12-10', [1,2]), group(5, '2026-12-07', [1,2,3]), group(1, '2026-12-08', [1,2,3]),
    group(2, '2026-12-08', [1,2,3]), group(6, '2026-12-09', [1,4]),
  ])).toEqual(new Set([1,4,5]))
})

it('同批归组并入同事件的新增成员，保留只共享一篇的其他事件', () => {
  const group = (title: string, articleIds: number[]) => ({ title, articleIds, summary: '公开进展' })
  const groups = validGroups({ groups: [
    group('试点工程', [1, 2, 3]), group('试点验收结果', [2, 3, 4]),
    group('独立项目', [4, 5, 6]),
  ] }, articles)
  expect(groups.map(g => g.ids)).toEqual([[1, 2, 3, 4], [5, 6]])
})
it('低量日报可只选一篇且无分组，精选与分组分别截至六条和四组', () => {
  const raw = { headline: '今日试点', overview: '政策征求意见。', topPicks: [story(1)], sections: [] }
  expect(validBrief(raw, articles, [])).toMatchObject({ topPicks: [{ articleIds: [1] }], sections: [], sourceArticleIds: [1] })
  expect(() => validBrief({ ...raw, topPicks: [story(999)] }, articles, [])).toThrow('insufficient_grounded_items')
  const extended = [...articles, { ...articles[5], id: 7 }]
  expect(validBrief({ ...raw, topPicks: extended.map(a => story(a.id)) }, extended, []).topPicks).toHaveLength(6)
  expect(validBrief({ ...raw, sections: extended.slice(1).map(a => story(a.id)) }, extended, []).sections).toHaveLength(4)
})

it('日报整组丢弃与精选或前序分组重叠的文案和引用', () => {
  const candidates = [...articles, { ...articles[5], id: 7 }]
  const clusters = [[1, 4], [1, 2], [2, 5], [4, 7]].map((articleIds, i) => ({ id: 50 + i, title: '试点', articleIds }))
  const topPicks = [story(999), { ...story(4), clusterIds: [50] }, story(1)]
  const sections = [
    { ...story(7), title: '精选文章重复文案', articleIds: [1, 7] },
    { ...story(7), title: '精选成员重复文案', clusterIds: [51, 53] },
    { ...story(3), clusterIds: [52, 999] },
    { ...story(7), title: '前序组成员重复文案', articleIds: [5, 7] },
    story(6),
  ]
  const brief = validBrief({ headline: '今日试点', overview: '政策征求意见。', topPicks, sections }, candidates, clusters)
  expect(brief.topPicks).toEqual([{ ...story(4), articleIds: [4], clusterIds: [50] }])
  expect(brief.sections).toEqual([
    { ...story(3), articleIds: [3], clusterIds: [52] },
    { ...story(6), articleIds: [6], clusterIds: [] },
  ])
  const references = [...brief.topPicks, ...brief.sections].flatMap(item => [
    ...item.articleIds, ...item.clusterIds.flatMap(id => clusters.find(cluster => cluster.id === id)!.articleIds),
  ])
  expect(brief.sourceArticleIds).toEqual([...new Set(references)].sort((a, b) => a - b))
  expect(brief.sourceArticleIds).toEqual([1, 2, 3, 4, 5, 6])
})

it('文章发布日期和跨源成员日期均可用公历中文或 ISO 形式回查', () => {
  expect(validateEnrichment(a, { ...result, summary: '2026年12月10日公布征求意见稿。' }).summary)
    .toContain('2026年12月10日')
  const groups = validGroups({ groups: [{ title: '试点进展', summary: '2026年12月2日发布意见。',
    articleIds: [1,2], roles: { '1':'官方解读', '2':'张三' } }] }, articles)
  expect(groups[0].roles).toEqual(['官方解读','关联发布'])
  expect(() => validateEnrichment(a,{ ...result, summary:'2026年12月25日实施。' })).toThrow('ungrounded')
})

it('禁令的忠实改写不会因情态词不同而被判为虚构文号或条款', () => {
  expect(validateEnrichment({ ...a, bodyParagraphs:['不得擅自变更设计文件。'] },
    { ...result, summary:'禁止擅自变更设计文件。' }).summary).toBe('禁止擅自变更设计文件。')
})

it('引用公文号时允许补充引导词，仍核验发文代字与序号', () => {
  const source = { ...a, bodyParagraphs: ['有关要求见申报和验收工作的通知（苏建函质安〔2026〕240号）。'] }
  const summary = '城乡建设厅根据苏建函质安〔2026〕240号公开项目信息。'
  expect(validateEnrichment(source, { ...result, summary }).summary).toBe(summary)
  for (const wrong of [summary.replace('苏建', '皖建'), summary.replace('苏建函', ''), summary.replace('240号', '241号')]) {
    expect(() => validateEnrichment(source, { ...result, summary: wrong })).toThrow('ungrounded')
  }
})
it('公文号可在不同的字段和语句中引用，仍核验原始发文代字', () => {
  const source = { ...a, bodyParagraphs: ['文件编号 沪建标定〔2026〕530 号 记录形式 公开类别 主动公开'] }
  const summary = '该通知文号为沪建标定〔2026〕530号。'
  expect(validateEnrichment(source, { ...result, summary }).summary).toBe(summary)
  expect(() => validateEnrichment(source, { ...result, summary: summary.replace('沪建标定', '沪建标') })).toThrow('ungrounded')
})
it('有实施方案正文时拒绝只复读印发标题和发文部门的摘要', () => {
  const a = { id: 863, sourceId: 'official-henan' as const, publisher: '河南省住房和城乡建设厅',
    publishedAt: '2026-12-01', title: '关于印发科技创新赋能住房城乡建设高质量发展实施方案的通知',
    bodyParagraphs: ['到2028年，建成不少于20家省建设科技创新平台。'.repeat(23)],
    attachments: [], allowedAttachmentHosts: [], contentHash: 'fixture' }
  const v = { summary: '河南省住房和城乡建设厅印发科技创新赋能住房城乡建设高质量发展实施方案的通知。',
    keyPoints: ['印发科技创新赋能住房城乡建设高质量发展实施方案', '由河南省住房和城乡建设厅等四部门联合发布'], eventTopicKey: null }
  expect(() => validateEnrichment(a, v)).toThrow('boilerplate_enrichment')
  expect(validateEnrichment(a, { ...v, summary: '到2028年建成不少于20家省建设科技创新平台。' }).summary).toContain('20家')
  expect(validateEnrichment({ ...a, bodyParagraphs: [] }, { ...v, summary: '正文仅含印发通知，具体内容请查看官网原文。' }).summary)
    .toContain('请查看官网原文')
})

it('日期格式可对照同一公告，公文引导词可改写，缺证条款及其他日期仍拦截', () => {
  const source = { ...a, bodyParagraphs: ['按苏建函质安〔2026〕240号通知，书面反馈截至2026年12月01日。'] }
  const summary = '根据苏建函质安[2026]240号通知，书面反馈截至2026-12-1。'
  expect(validateEnrichment(source, { ...result, summary }).summary).toBe(summary)
  for (const wrong of [
    summary.replace('12-1', '12-2'), summary.replace('240号', '241号'), summary + '依据第510条公开名单。',
  ]) expect(() => validateEnrichment(source, { ...result, summary: wrong })).toThrow('ungrounded')
})

it('grounded 支持连字符、前导零、YYYY-MM、汉字日期、显式区间端点与同年省略月日等价，且不误伤门牌序号', () => {
  const rich = {
    ...a,
    publishedAt: '2026-12-10',
    bodyParagraphs: [
      '规划期为2026—2030年，执行GB/T 50016—2014与DB32/T 4123－2026。',
      '二〇二六年十二月印发方案，请于10月31日前报送，会议于12月23日至24日召开。',
      '项目实施周期为2026年01月05日至2026年06月30日，单项补贴200—500万元（上限5,000万元）。',
      '办公地点位于建设路28号3号楼，公示期7日内受理复核。',
    ],
  }
  const okSummaries = [
    '2026年启动并到2030年完成目标，按GB/T 50016-2014与DB32/T 4123-2026实施。',
    '2026-12印发方案，2026年1月5日起实施，2026年6月30日验收。',
    '材料需于2026年10月31日前提交，2026年12月23日与2026年12月24日召开会议。',
    '单项补贴最低200万元、最高500万元，总盘子0.5亿元，位于建设路28号3号楼7日内受理。',
  ]
  for (const summary of okSummaries) {
    expect(validateEnrichment(rich, { ...result, summary }).summary).toBe(summary)
  }
  // 正文落款明确给出 YYYY 年时，省略年份的月日同样允许同一年补全
  const signoffSource = '请于10月31日前完成材料报送。\n江苏省住房和城乡建设厅\n二〇二六年十月十五日'
  expect(grounded('2026年10月31日前完成报送。', signoffSource)).toBe('2026年10月31日前完成报送。')
  expect(grounded('2026-10发布通知，10月31日前报送。', signoffSource)).toContain('2026-10')
})

it('grounded 严格拦截跨年编造、区间中插年、未出现月日、文号、条款号与金额，并返回脱敏 detail', () => {
  const source = {
    ...a,
    publishedAt: '2026-12-10',
    bodyParagraphs: [
      '依据2020年印发的旧办法，规划期为2026—2030年。',
      '上年度任务已于2025年10月31日前完成，本次会议于12月23日至24日召开，跨年任务为2026年12月25日至1月5日。',
      '单项奖补最高200万元。',
    ],
  }
  const badCases: [string, string][] = [
    ['2020年12月23日召开会议。', 'date:2020年12月23日'],
    ['2025年12月23日召开会议。', 'date:2025年12月23日'],
    ['2027年12月24日结束会议。', 'date:2027年12月24日'],
    ['2026年10月31日前完成上年度任务。', 'date:2026年10月31日'],
    ['2028年开展中期验收。', 'date:2028年'],
    ['2031年全面收官。', 'date:2031年'],
    ['2026年12月26日发布结果。', 'date:2026年12月26日'],
    ['2月23日提交复核材料。', 'date:2月23日'],
    ['跨年任务于2026年1月5日结束。', 'date:2026年1月5日'],
    ['依建标〔2026〕99号办理。', 'doc_no:建标〔2026〕99号'],
    ['按第八条追究责任。', 'clause:第八条'],
    ['单项奖补最高500万元。', 'amount:500万元'],
    ['配套资金3000元。', 'amount:3000元'],
  ]
  for (const [summary, expectedDetail] of badCases) {
    let caught: unknown
    try { validateEnrichment(source, { ...result, summary }) } catch (e) { caught = e }
    expect(caught).toMatchObject({ code: 'ungrounded', detail: expectedDetail })
  }
  // 无任何落款或发布年份时，绝不允许给省略年份的月日补年份
  expect(() => grounded('2026年10月31日前报送。', '请于10月31日前报送。')).toThrow('ungrounded')
  // 带结构化维度前缀的纯复述壳子仍被识别为 boilerplate_enrichment
  const longNotice = {
    ...a, title: '关于印发科技创新赋能住房城乡建设高质量发展实施方案的通知',
    bodyParagraphs: ['到2028年建成不少于20家省建设科技创新平台。'.repeat(23)],
  }
  let boilerplateErr: unknown
  try {
    validateEnrichment(longNotice, {
      summary: '印发科技创新赋能住房城乡建设高质量发展实施方案的通知。',
      keyPoints: ['【核心目标】印发科技创新赋能住房城乡建设高质量发展实施方案', '【适用范围】由市住建局发布'],
      eventTopicKey: null,
    })
  } catch (e) { boilerplateErr = e }
  expect(boilerplateErr).toMatchObject({ code: 'boilerplate_enrichment', detail: 'repeats_notice_title' })
})

it('validGroups 单组级容错：跳过异常组而不抛弃同批有效组，且支持规范角色词', () => {
  const groups = validGroups({
    groups: [
      { title: '试点推进', summary: '按建标〔2026〕999号办理。', articleIds: [1, 2], roles: { '1': '中央原发', '2': '省级转发' } },
      { title: '试点推进', summary: '', articleIds: [3, 4], roles: { '3': '公开征求意见', '4': '地方落实' } },
      { title: '试点征求意见', summary: '公开征求意见并跨省传导落实。', articleIds: [1, 2], roles: { '1': '中央原发', '2': '省级转发' } },
      { title: '试点标准落实', summary: '多地跟进试点标准征求意见。', articleIds: [3, 4], roles: { '3': '标准发布', '4': '配套细则' } },
    ],
  }, articles)
  expect(groups).toHaveLength(2)
  expect(groups.map(g => g.ids)).toEqual([[1, 2], [3, 4]])
  expect(groups[0].roles).toEqual(['中央原发', '省级转发'])
  expect(groups[1].roles).toEqual(['标准发布', '配套细则'])
})

it('B03/B04/B05/N05 回归：跨年区间、跨文借年、金额区间下限与中文金额、文号精确匹配、分段手机号/国际化邮箱、角色白名单与全败拒绝', () => {
  // B03: 省略年份跨年区间（含 ～ / 起至 变体）严禁补全为 2026年1月5日
  const crossYear = {
    ...a, publishedAt: '2026-12-20',
    bodyParagraphs: ['专项检查时间为12月20日至1月5日，材料受理为12月25日至5日。'],
  }
  expect(validateEnrichment(crossYear, { ...result, summary: '专项检查时间为12月20日至1月5日。' }).summary).toContain('1月5日')
  expect(() => validateEnrichment(crossYear, { ...result, summary: '检查将于2026年1月5日结束。' })).toThrow('ungrounded')
  expect(() => validateEnrichment(crossYear, { ...result, summary: '受理截止2026年12月5日。' })).toThrow('ungrounded')
  for (const variant of ['活动时间为12月20日～1月5日。', '活动时间为12月20日起至1月5日。']) {
    const s = { ...a, publishedAt: '2026-12-20', bodyParagraphs: [variant] }
    expect(() => validateEnrichment(s, { ...result, summary: '活动将于2026年1月5日截止。' }), variant).toThrow('ungrounded')
  }

  // B03: 归组按成员逐篇建证据，严禁成员甲的年份借给成员乙的省略年份月日
  const crossArticleCandidates: L2Candidate[] = [
    { id: 10, source: '甲', date: '2025-11-01', title: '试点方案原发', summary: '印发试点方案。', tags: ['智能建造'], score: 80, topic: null },
    { id: 11, source: '乙', date: '2026-03-10', title: '试点方案落实', summary: '请于10月31日前完成试点报送。', tags: ['智能建造'], score: 75, topic: null },
  ]
  expect(validGroups({
    groups: [{ title: '试点方案', summary: '乙地要求2026年10月31日前完成试点报送。', articleIds: [10, 11], roles: { '10': '中央原发', '11': '地方落实' } }],
  }, crossArticleCandidates)).toHaveLength(1)
  expect(() => validGroups({
    groups: [{ title: '试点方案', summary: '要求2025年10月31日前完成报送。', articleIds: [10, 11] }],
  }, crossArticleCandidates)).toThrow('all_groups_rejected')

  // B04: 金额区间下限（含 ～ / 万至 独立单位变体）与中文数字金额严格对称核验
  const capSource = { ...a, bodyParagraphs: ['单个项目奖补上限1000万元。'] }
  for (const badAmount of ['单个项目奖补900—1000万元。', '单个项目奖补900～1000万元。', '单个项目奖补900万至1000万元。', '单个项目奖补九百万元。']) {
    expect(() => validateEnrichment(capSource, { ...result, summary: badAmount }), badAmount).toThrow('ungrounded')
  }
  expect(validateEnrichment(capSource, { ...result, summary: '单个项目奖补上限一千万元。' }).summary).toContain('一千万元')
  // 防跨段拼接：数字与下一段“元旦/年”绝不跨行合并
  expect(() => grounded('补助100元', '项目编号100\n元旦放假')).toThrow('ungrounded')
  expect(() => grounded('2026年1月5日', '项目编号2026\n年1月5日')).toThrow('ungrounded')

  // B04: 文号按完整 (代字, 年份, 序号) 精确匹配，覆盖全半角括号，严禁子串命中
  const docSource = { ...a, bodyParagraphs: ['依据住建〔2026〕8号通知执行。'] }
  expect(validateEnrichment(docSource, { ...result, summary: '按住建（2026）8号要求实施。' }).summary).toContain('住建（2026）8号')
  expect(() => validateEnrichment(docSource, { ...result, summary: '按建〔2026〕8号要求实施。' })).toThrow('ungrounded')
  expect(() => validateEnrichment(a, { ...result, summary: '依据建发（2029）99号办理。' })).toThrow('ungrounded')
  expect(() => validateEnrichment(a, { ...result, summary: '依据建发(2029)99号办理。' })).toThrow('ungrounded')

  // B05: 分段/空格/全角手机号与国际化邮箱一律拒绝
  for (const phoneSummary of ['咨询电话：138 0000 0000。', '联系电话：138-0000-0000。', '电话：１３８　００００　００００。']) {
    expect(() => validateEnrichment(a, { ...result, summary: phoneSummary }), phoneSummary).toThrow('private_contact')
  }
  for (const mailSummary of ['请发送至 demo@示例.测试。', '反馈邮箱：张三@住建.测试。']) {
    expect(() => validateEnrichment(a, { ...result, summary: mailSummary }), mailSummary).toThrow('private_email')
  }

  // B05: 角色白名单拒绝任意汉字（防人名泄露）
  const roleGroups = validGroups({
    groups: [{ title: '试点征求意见', summary: '公开征求意见。', articleIds: [1, 2], roles: { '1': '王建国', '2': '地方落实' } }],
  }, articles)
  expect(roleGroups[0].roles).toEqual(['关联发布', '地方落实'])

  // N05: 非空候选组全部校验失败时抛 all_groups_rejected，空组 [] 仍合法
  expect(validGroups({ groups: [] }, articles)).toEqual([])
  expect(() => validGroups({
    groups: [{ title: '试点', summary: '按建发（2029）99号办理。', articleIds: [1, 2] }],
  }, articles)).toThrow('all_groups_rejected')
})
