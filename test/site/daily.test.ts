import { load } from 'cheerio'
import { describe, expect, it } from 'vitest'
import type { PublicArticle, SiteDataSnapshot } from '../../src/contracts/index.js'
import { classificationOnly } from '../../src/shared/attachment-policy.js'
import { applyLimit } from '../../src/shared/reading-policy.js'
import { editions, formal, hasSubstantiveBody, isIllustrated, isIllustratedPolicy, summary } from '../../src/site/daily.js'
import { editionPage, statusBadge } from '../../src/site/daily-view.js'
import type { SiteShell } from '../../src/site/layout.js'

const sources: SiteDataSnapshot['sources'] = [
  {
    sourceId: 'official-mohurd', name: '住房和城乡建设部', shortName: '住建部',
    homeUrl: 'https://www.mohurd.gov.cn/', columns: [{ columnId: 'zc', name: '政策', entryUrl: 'https://www.mohurd.gov.cn/', articleCount: 1 }],
  },
  {
    sourceId: 'official-zhengzhou', name: '郑州市住房保障和房地产管理局', shortName: '郑州',
    homeUrl: 'https://zzfgg.zhengzhou.gov.cn/', columns: [{ columnId: 'zc', name: '政策', entryUrl: 'https://zzfgg.zhengzhou.gov.cn/', articleCount: 1 }],
  },
  {
    sourceId: 'official-beijing', name: '北京市住房和城乡建设委员会', shortName: '北京',
    homeUrl: 'https://zjw.beijing.gov.cn/', columns: [{ columnId: 'zc', name: '政策', entryUrl: 'https://zjw.beijing.gov.cn/', articleCount: 1 }],
  },
]

const shell: SiteShell = { base: new URL('https://buildsignal.capx-ai.com/'), sources, generatedAt: '2026-12-20T00:00:00Z', ai: true, daily: true }

function makeArticle(overrides: Partial<PublicArticle> & { id: number; title: string }): PublicArticle {
  const sourceId = overrides.sourceId ?? 'official-beijing'
  const source = sources.find(s => s.sourceId === sourceId) ?? sources[2]
  return {
    sourceId,
    sourceName: source.name,
    sourceShortName: source.shortName,
    columnId: 'zc',
    columnName: '政策',
    publisher: source.name,
    originalUrl: source.homeUrl + `article/${overrides.id}.html`,
    publishedAt: '2026-12-18',
    collectedAt: '2026-12-18T02:00:00Z',
    excerptParagraphs: ['各有关单位：', '现将相关工作要求通知如下，请认真贯彻落实。'],
    bodyParagraphs: ['各有关单位：', '现将相关工作要求通知如下，请结合实际认真贯彻落实并及时报送进展情况。'],
    bodyStatus: 'ok',
    attachments: [],
    ...overrides,
  }
}

function makeDecision(overrides: Partial<NonNullable<PublicArticle['decision']>> = {}): NonNullable<PublicArticle['decision']> {
  return {
    docType: '政策法规',
    docStage: '常规发布',
    coreTracks: ['智能建造'],
    domainTags: ['智能建造'],
    importanceScore: 75,
    tier: 'L2',
    tierReason: '核心赛道直通',
    lowConfidence: false,
    provider: 'gemini',
    model: 'gemini-decision-1',
    decidedAt: '2026-12-18T03:00:00Z',
    ...overrides,
  }
}

function makeAi(overrides: Partial<NonNullable<PublicArticle['ai']>> = {}): NonNullable<PublicArticle['ai']> {
  return {
    summary: '明确推进智能建造试点示范，提出关键任务与保障措施。',
    keyPoints: ['要点一：明确适用范围和目标要求。', '要点二：规定进度安排和责任分工。'],
    tags: ['智能建造'],
    importanceScore: 75,
    importanceReason: '核心赛道直通',
    eventTopicKey: null,
    attachmentUsed: true,
    attachmentNotes: null,
    provider: 'gemini',
    model: 'gemini-3.8-flash',
    enrichedAt: '2026-12-18T04:00:00Z',
    ...overrides,
  }
}

describe('hasSubstantiveBody', () => {
  it('排除占位句、纯标题/发文机关/日期行，只按 >=80 字正文识别', () => {
    expect(hasSubstantiveBody(makeArticle({
      id: 1, title: '关于印发某规划的通知',
      bodyParagraphs: ['关于印发某规划的通知', '本文主要内容以官网附件形式发布。', '郑州市住房保障和房地产管理局', '2026年12月18日'],
    }))).toBe(false)
    expect(hasSubstantiveBody(makeArticle({
      id: 2, title: '关于印发某规划的通知',
      bodyParagraphs: ['本文主要内容详见附件。', '附件：规划全文.pdf'],
    }))).toBe(false)
    expect(hasSubstantiveBody(makeArticle({
      id: 3, title: '关于印发某规划的通知',
      bodyParagraphs: ['为推进高质量发展，特制定本方案。各地应于规定期限内报送落实情况，明确年度任务、责任分工、实施步骤和监督检查要求。'.repeat(2)],
    }))).toBe(true)
    expect(hasSubstantiveBody(makeArticle({
      id: 4, title: '长单段通知',
      bodyParagraphs: ['本文件围绕智能建造与建筑工业化协同发展明确了总体要求、核心任务、试点安排、标准体系建设和组织保障措施，'
        + '要求相关单位结合地方实际制定年度工作计划并强化全过程质量安全监管。'],
    }))).toBe(true)
    expect(hasSubstantiveBody(makeArticle({
      id: 5, title: '图解政策', bodyStatus: 'media_only', bodyParagraphs: [],
    }))).toBe(false)
  })
})

describe('formal / priority / 12014 扫描件 L2', () => {
  it('formal 识别发展规划、规划纲要、实施意见、指导意见、行动方案、若干措施、专项规划、工作方案及〈〉书名号', () => {
    const positives = [
      '关于印发〈郑州市智能建造发展规划（2026-2030年）〉的通知',
      '关于印发《城市更新规划纲要》的通知',
      '关于印发《推进好房子建设实施意见》的通知',
      '关于印发《智慧建筑发展指导意见》的通知',
      '关于印发《绿色建筑提质行动方案（2026—2028年）》的通知',
      '关于印发《支持建筑业高质量发展若干措施》的通知',
      '关于印发《市政基础设施专项规划》的通知',
      '关于印发《建筑市场整治工作方案》的通知',
      '关于印发广州市智能建造发展规划（2026-2030年）的通知',
    ]
    for (const [i, title] of positives.entries()) {
      expect(formal(makeArticle({ id: 100 + i, title })), title).toBe(true)
    }
    expect(formal(makeArticle({ id: 201, title: '关于《智能建造发展规划》公开征求意见的通知' }))).toBe(false)
    expect(formal(makeArticle({ id: 202, title: '关于《绿色建筑行动方案》的政策解读' }))).toBe(false)
    expect(formal(makeArticle({ id: 203, title: '关于开展《工作方案》试点申报的通知' }))).toBe(false)
  })

  it('12014 扫描件 L2 发展规划稳进 topPicks，压过低分地市精读新闻并标注扫描件附件·未精读', () => {
    const zhengzhou12014 = makeArticle({
      id: 12014,
      sourceId: 'official-zhengzhou',
      title: '关于印发〈郑州市智能建造发展规划（2026-2030年）〉的通知',
      bodyParagraphs: ['本文主要内容以官网附件形式发布。'],
      attachments: [{ name: '郑州市智能建造发展规划（2026-2030年）.pdf', url: 'https://zzfgg.zhengzhou.gov.cn/12014.pdf' }],
      decision: makeDecision({ importanceScore: 72, tier: 'L2', tierReason: '核心赛道直通（扫描件附件·未精读）' }),
    })
    const localNewsWithSummary = makeArticle({
      id: 12020,
      sourceId: 'official-beijing',
      title: '某区召开装配式建筑工作交流会',
      decision: makeDecision({ docType: '行业动态', coreTracks: [], domainTags: ['建筑工业化'], importanceScore: 58, tier: 'L2' }),
      ai: makeAi({ summary: '会议交流了近期项目经验与后续安排。', importanceScore: 58 }),
    })
    const mohurdPolicy = makeArticle({
      id: 12021,
      sourceId: 'official-mohurd',
      title: '关于深化建筑工程质量安全治理的指导性通知',
      decision: makeDecision({ docType: '政策法规', coreTracks: [], domainTags: ['质量安全'], importanceScore: 75, tier: 'L2' }),
    })
    const consultation = makeArticle({
      id: 12022,
      sourceId: 'official-beijing',
      title: '关于装配式建筑技术导则公开征求意见的通知',
      decision: makeDecision({ docType: '标准规范', docStage: '征求意见', coreTracks: ['建筑工业化'], domainTags: ['建筑工业化'], importanceScore: 74, tier: 'L2' }),
    })
    const majorPlan = makeArticle({
      id: 12023,
      sourceId: 'official-beijing',
      title: '关于北京市城市更新专项规划公示的公告',
      decision: makeDecision({ docType: '政策法规', coreTracks: ['城市更新'], domainTags: ['城市更新'], importanceScore: 76, tier: 'L2' }),
    })
    const rectify = makeArticle({
      id: 12024,
      sourceId: 'official-beijing',
      title: '关于环保督察整改完成销号情况的公示',
      decision: makeDecision({ docType: '监管与许可', coreTracks: [], domainTags: ['质量安全'], importanceScore: 70, tier: 'L1' }),
    })
    const minorPlan = makeArticle({
      id: 12025,
      sourceId: 'official-beijing',
      title: '关于某地块保护规划报批前公示的公告',
      decision: makeDecision({ docType: '政策法规', coreTracks: [], domainTags: ['城市更新'], importanceScore: 72, tier: 'L1' }),
    })

    const [issue] = editions(
      [zhengzhou12014, localNewsWithSummary, mohurdPolicy, consultation, majorPlan, rectify, minorPlan],
      sources, '2026-12-18',
    )
    const pickIds = issue.topPicks.map(p => p.articleIds[0])
    expect(pickIds[0]).toBe(12014)
    expect(pickIds.indexOf(12021)).toBeLessThan(pickIds.indexOf(12020))
    expect(pickIds.indexOf(12022)).toBeLessThan(pickIds.indexOf(12020))
    expect(pickIds).toContain(12023)
    expect(pickIds).not.toContain(12024)
    expect(pickIds).not.toContain(12025)

    const map = new Map([zhengzhou12014, localNewsWithSummary, mohurdPolicy, consultation, majorPlan, rectify, minorPlan].map(a => [a.id, a]))
    const $ = load(editionPage(shell, 'daily/2026-12-18/index.html', issue, map, ''))
    const card = $('[data-article="12014"]')
    expect(card.find('.digest-badge').text()).toBe('扫描件附件')
    expect(card.find('.brief-actions a').attr('href')).toBe(zhengzhou12014.originalUrl)
    expect(card.find('.pick-summary')).toHaveLength(0)
  })
})

describe('summary / sensitive / groups 摘要与徽章', () => {
  it('已脱敏 L2 AI 摘要包含项目清单/名录且放行标准号/文号/年份/金额，仍拦截邮箱和手机/身份证号', () => {
    const allowed = makeArticle({
      id: 301,
      title: '关于发布智能建造标准实施要求的通知',
      decision: makeDecision({ tier: 'L2' }),
      ai: makeAi({
        summary: '依据建质〔2026〕123456号和GB/T 50378-2019，2026-2030年统筹项目清单与推荐名录，预算1000000000元。',
        attachmentUsed: true,
        attachmentNotes: '附件《篇幅较长及扫描件（说明）.doc》已读取全文。',
      }),
    })
    expect(summary(allowed)).toBe('')
    for (const text of ['GB 50016-2014', '建标〔2026〕123号', '2026-2030年', '12000万元']) {
      expect(summary({ ...allowed, id: 305, ai: makeAi({ summary: text }) }), text).toBe(text)
    }

    const blocked = [
      '详情请联系李某，邮箱 test@example.gov.cn',
      '联系电话：010-66001234',
      '联系人：王某',
      '咨询手机 13800138000',
      '咨询 138-0013-8000',
      '全角手机号 １３９１２３４５６７８',
      '身份证号 11010119900101123X',
    ]
    for (const [i, text] of blocked.entries()) {
      const bad = makeArticle({
        id: 310 + i, title: '测试摘要', decision: makeDecision(), ai: makeAi({ summary: text }),
      })
      expect(summary(bad), text).toBe('')
    }
  })

  it('分组条目保留摘要，只为扫描件附件加标记', () => {
    const picks = Array.from({ length: 8 }, (_, i) => makeArticle({
      id: 400 + i,
      title: `关于印发《智能建造工作方案${i}》的通知`,
      decision: makeDecision({ importanceScore: 90 - i }),
    }))
    const groupedClipped = makeArticle({
      id: 420, title: '某地智能建造推进情况通报',
      decision: makeDecision({ docType: '行业动态', importanceScore: 70 }),
      ai: makeAi({ summary: '总结阶段性进展及下一步计划。', attachmentUsed: true, attachmentNotes: '附件《长报告.pdf》篇幅较长，本次仅提取节选。' }),
    })
    const groupedRead = makeArticle({
      id: 421, title: '某地智慧工地交流动态',
      decision: makeDecision({ docType: '行业动态', importanceScore: 68 }),
      ai: makeAi({ summary: '梳理典型做法与观摩安排。', attachmentUsed: false, attachmentNotes: '附件《图片说明.pdf》暂无可提取文本' }),
    })
    const groupedScanned = makeArticle({
      id: 422, title: '某地政策附件通知',
      bodyParagraphs: ['本文主要内容以官网附件形式发布。'],
      decision: makeDecision({ docType: '监管与许可', coreTracks: [], domainTags: ['质量安全'], tier: 'L1', importanceScore: 40, tierReason: '扫描件附件未精读' }),
    })
    const groupedUnread = makeArticle({
      id: 423, title: '某地监管附件通知',
      decision: makeDecision({ docType: '监管与许可', coreTracks: [], domainTags: ['质量安全'], tier: 'L1', importanceScore: 40, tierReason: classificationOnly }),
    })
    const groupedBody = makeArticle({
      id: 424, title: '某地工程质量检查情况',
      bodyParagraphs: ['本次工程质量检查明确了检查范围、资料核验要求、问题整改期限和复核程序，各有关单位应按要求报送整改进展并接受后续监督。'.repeat(2)],
      decision: makeDecision({ docType: '监管与许可', coreTracks: [], domainTags: ['质量安全'], tier: 'L1', importanceScore: 40 }),
    })
    const groupedTitleOnly = makeArticle({
      id: 425, title: '某地简短提示通知',
      bodyParagraphs: ['本文主要内容以官网附件形式发布。'],
      decision: makeDecision({ docType: '行业动态', coreTracks: [], domainTags: ['市政公用'], tier: 'L1', importanceScore: 30 }),
    })
    const all = [...picks, groupedClipped, groupedRead, groupedScanned, groupedUnread, groupedBody, groupedTitleOnly]
    const [issue] = editions(all, sources, '2026-12-18')
    expect(issue.topPicks).toHaveLength(8)
    const $ = load(editionPage(shell, 'daily/2026-12-18/index.html', issue, new Map(all.map(a => [a.id, a])), ''))
    expect($('[data-article="420"] .digest-badge')).toHaveLength(0)
    expect($('[data-article="420"] .pick-summary').text()).toBe('总结阶段性进展及下一步计划。')
    expect($('[data-article="421"] .digest-badge').text()).toBe('扫描件附件')
    expect($('[data-article="421"] .pick-summary').text()).toBe('')
    expect($('[data-article="422"] .digest-badge').text()).toBe('扫描件附件')
    expect($('[data-article="423"] .digest-badge')).toHaveLength(0)
    expect($('[data-article="424"] .digest-badge')).toHaveLength(0)
    expect($('[data-article="425"] .digest-badge')).toHaveLength(0)
  })
})

describe('纯图解政策单列 & 动态配额', () => {
  it('非受限纯图解 L2 单列图解政策轻分组且受限类严格排除', () => {
    const validImage = makeArticle({
      id: 501,
      title: '一图读懂超长期特别国债支持住宅老旧电梯更新政策',
      bodyStatus: 'media_only',
      bodyParagraphs: [],
      excerptParagraphs: [],
      decision: makeDecision({ docType: '政策法规', coreTracks: ['城市更新'], domainTags: ['城市更新'], tier: 'L2' }),
    })
    const restrictedImage = makeArticle({
      id: 502,
      title: '图解绿色建筑项目验收材料清单',
      bodyStatus: 'media_only',
      bodyParagraphs: [],
      excerptParagraphs: [],
      decision: makeDecision({ docType: '项目与试点', tier: 'L2' }),
    })
    const restrictedListImage = makeArticle({
      id: 504,
      title: '图解绿色建筑示范项目验收名单公示',
      bodyStatus: 'media_only',
      bodyParagraphs: [],
      excerptParagraphs: [],
      decision: makeDecision({ docType: '项目与试点', tier: 'L2' }),
    })
    const roster = makeArticle({
      id: 503,
      title: '关于公布2026年注册建造师注册人员名单的公告',
      decision: makeDecision({ tier: 'L2' }),
    })
    applyLimit(validImage)
    applyLimit(restrictedImage)
    applyLimit(restrictedListImage)
    applyLimit(roster)
    expect(isIllustratedPolicy(validImage)).toBe(true)
    expect(isIllustratedPolicy(restrictedImage)).toBe(false)
    expect(isIllustratedPolicy(restrictedListImage)).toBe(false)
    expect(isIllustratedPolicy(roster)).toBe(false)

    const [issue] = editions([validImage, restrictedImage, restrictedListImage, roster], sources, '2026-12-18')
    expect(issue.illustratedIds).toEqual([501])
    expect(issue.topPicks).toHaveLength(0)
    expect(issue.countedOnly).toBe(3)

    const $ = load(editionPage(shell, 'daily/2026-12-18/index.html', issue, new Map([[501, validImage], [502, restrictedImage], [503, roster], [504, restrictedListImage]]), ''))
    expect($('.digest-illustrated h2').text()).toContain('图解政策')
    expect($('.digest-illustrated [data-article="501"] .digest-badge').text()).toBe('图解')
    expect($('.digest-illustrated [data-article="502"]')).toHaveLength(0)
    expect($('.digest-illustrated [data-article="503"]')).toHaveLength(0)
    expect($('.digest-illustrated [data-article="504"]')).toHaveLength(0)
  })

  it('高发文量日（unique >= 25）topPicks 配额动态放宽至最多 12 篇，24 篇维持 8 篇', () => {
    const makeBatch = (n: number) => Array.from({ length: n }, (_, i) => makeArticle({
      id: 600 + i,
      title: `关于印发《智能建造行动方案第${i}期》的通知`,
      decision: makeDecision({ importanceScore: 80 }),
    }))
    const [ed24] = editions(makeBatch(24), sources, '2026-12-18')
    expect(ed24.topPicks).toHaveLength(8)
    const [ed25] = editions(makeBatch(25), sources, '2026-12-18')
    expect(ed25.topPicks).toHaveLength(12)
  })
})

describe('原版清爽日报、同文合并与敏感信息拦截', () => {
  it('恢复原版清爽日报：不输出本期主线、跨源联动、pickExtra 与补录标记，同文转发仍合并出处', () => {
    const ministry = makeArticle({
      id: 901, sourceId: 'official-mohurd', firstSeenDay: '2026-12-19',
      title: '关于印发《智能建造试点城市工作方案》的通知',
      attachments: [{ name: '方案.pdf', url: 'https://www.mohurd.gov.cn/901.pdf' }],
      decision: makeDecision({ importanceScore: 90, domainTags: ['智能建造', '建筑工业化', '绿色建筑'], coreTracks: ['智能建造'] }),
      ai: makeAi({ keyPoints: ['【核心目标】2027年试点城市达到30个。', '联系人：王某，联系电话：010-66001234', '【执行节点】12月31日前报送方案。'] }),
    })
    const local = makeArticle({
      id: 902, sourceId: 'official-beijing', firstSeenDay: '2026-12-19',
      title: '关于转发《智能建造试点城市工作方案》的通知',
      bodyParagraphs: ['各有关单位：', '现将《智能建造试点城市工作方案》转发给你们，请结合实际认真贯彻落实。'],
      decision: makeDecision({ importanceScore: 80, domainTags: ['智能建造'] }),
    })
    const other = makeArticle({ id: 903, sourceId: 'official-zhengzhou', title: '关于加强智能建造项目管理的通知', decision: makeDecision({ importanceScore: 70 }) })
    const all = [ministry, local, other]
    const [issue] = editions(all, sources, '2026-12-18')
    expect('lead' in issue).toBe(false)
    expect('linkage' in issue).toBe(false)
    // 地方原样转发并入部委原发，只留出处链接。
    expect(issue.copies.get(901)?.map(a => a.id)).toEqual([901, 902])
    expect(issue.sourceArticleIds).not.toContain(902)
    const map = new Map(all.map(a => [a.id, a]))
    const html = editionPage(shell, 'daily/2026-12-18/index.html', issue, map, '')
    const $ = load(html)
    expect($('.issue-summary h3').text()).toBe('3 篇发文，来自 3 个部门')
    expect($('.issue-summary h3 a')).toHaveLength(0)
    expect(html).not.toMatch(/补录|本期主线|跨源联动|补录批次|去重后/)
    expect($('.pick-points, .pick-meta, .pick-att, .pick-hot, .issue-lead, .digest-linkage, .digest-supplements, .linkage-item')).toHaveLength(0)
    const card = $('.pick-list [data-article="901"]')
    expect(card.find('.digest-badge')).toHaveLength(0)
    expect(card.find('.pick-summary').text()).toBe('明确推进智能建造试点示范，提出关键任务与保障措施。')
    expect(card.find('.brief-actions a').map((_, el) => $(el).text()).get()).toEqual(['住建部 ↗', '北京 ↗'])
    expect(html).not.toMatch(/联系人|010-66001234/)
  })

  it('图解只标真实图解政策，其余纯图标图片正文', () => {
    const illustrated = makeArticle({ id: 1001, title: '一图读懂住宅老旧电梯更新政策', bodyStatus: 'media_only', bodyParagraphs: [], excerptParagraphs: [] })
    const plainImage = makeArticle({ id: 1002, title: '关于开展住房公积金业务的公告', bodyStatus: 'media_only', bodyParagraphs: [], excerptParagraphs: [] })
    const rosterImage = makeArticle({ id: 1003, title: '图解绿色建筑示范项目验收名单公示', bodyStatus: 'media_only', bodyParagraphs: [], excerptParagraphs: [] })
    expect([illustrated, plainImage, rosterImage].map(isIllustrated)).toEqual([true, false, false])
    expect([illustrated, plainImage, rosterImage].map(statusBadge)).toEqual(['图解', '图片正文', '图片正文'])
  })

  it('拦截空格/连字符分段手机号、全角数字与国际化邮箱，不进入日报摘要与要点', () => {
    for (const [i, text] of [
      '详情咨询 138 0000 0000 获取指南。',
      '咨询电话 138-0000-0000。',
      '咨询 138—0000—0000。',
      '全角分段 １３８ ００００ ００００。',
      '反馈请发至 demo@示例.测试。',
    ].entries()) {
      const a = makeArticle({ id: 1100 + i, title: '智能建造通知', decision: makeDecision(), ai: makeAi({ summary: text }) })
      expect(summary(a), text).toBe('')
    }
  })
})
