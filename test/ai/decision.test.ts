import { expect, it, vi } from 'vitest'
import { Budget } from '../../src/ai/budget.js'
import { AiClient } from '../../src/ai/client.js'
import { computeTier, decideArticle, decisionBodyExcerpt, type RawDecision } from '../../src/ai/decision.js'
import { enrichArticle } from '../../src/ai/enrich.js'
import { domainTags, type PublicArticle } from '../../src/contracts/index.js'
import { applyLimit, readingNotice, titleOnlyImageEligible } from '../../src/shared/reading-policy.js'
import { decisionReply } from './fixtures.js'

const raw: RawDecision = {
  docType: '行业动态', docStage: '常规发布', docTypeConfidence: 0.9, domains: {},
  routineNoiseProb: 0.1, routineNoiseConfidence: 0.9, valueLevelExpected: 1,
}
const local = { sourceId: 'official-beijing' }, central = { sourceId: 'official-mohurd' }
const tier = (fields: Partial<RawDecision>, meta = local) => computeTier({ ...raw, ...fields }, meta)

it('截取决策正文首尾并保留住建部重要类型保底分', () => {
  const text = decisionBodyExcerpt(['a'.repeat(3500), 'b'.repeat(2500)])
  expect(text).toHaveLength(5005)
  expect(text.startsWith('a'.repeat(3000))).toBe(true)
  expect(text.endsWith('b'.repeat(2000))).toBe(true)
  expect(tier({ docType: '标准规范', valueLevelExpected: 0, routineNoiseProb: 0.699 }, central).importanceScore).toBeGreaterThanOrEqual(70)
})

it('核心与普通领域均从 0.72 入选，核心命中时低分信息保底 72 分并进 L2', () => {
  const decision = tier({ routineNoiseProb: 0.699, valueLevelExpected: 0, domains: {
    智能建造: { prob: 0.72, confidence: 0.58 }, 绿色建筑: { prob: 0.719, confidence: 0.25 },
    住房保障: { prob: 0.71, confidence: 0.12 }, 房地产管理: { prob: 0.74, confidence: 0.9 },
  } })
  expect(decision).toMatchObject({ tier: 'L2', coreTracks: ['智能建造'], domainTags: ['房地产管理', '智能建造'],
    importanceScore: 72, minConfidence: 0.58, lowConfidence: true, tierReason: '核心赛道直通',
    coreTrackProbs: { 绿色建筑: 0.719 }, domainTagProbs: { 住房保障: 0.71 } })
  expect(tier({ routineNoiseProb: 0.7, domains: { 智能建造: { prob: 0.72, confidence: 1 } } }).tier).toBe('L1')
})

it('14 个领域都过线时按概率、核心属性和定义序稳定截断为三项', () => {
  const domains = Object.fromEntries([...domainTags].reverse().map(tag => [tag, { prob: 0.9, confidence: 0.95 }]))
  for (const tag of ['住房保障', 'BIM与数字住建', '智能建造']) domains[tag].prob = 0.96
  domains.房地产管理.prob = 0.98
  const ranked = tier({ domains })
  expect(ranked.domainTags).toEqual(['房地产管理', '智能建造', 'BIM与数字住建'])
  expect(ranked.coreTracks).toEqual(['智能建造', 'BIM与数字住建'])
  expect(Object.keys(ranked.domainTagProbs)).toHaveLength(14)
})

it.each(['政策法规', '标准规范', '项目与试点'] as const)('住建部 %s 在噪音阈值以内直通', docType => {
  expect(tier({ docType, routineNoiseProb: 0.699 }, central).tier).toBe('L2')
  expect(tier({ docType, routineNoiseProb: 0.7 }, central).tier).toBe('L1')
  expect(tier({ docType, routineNoiseProb: 0.8 }).tier).toBe('L1')
})
it('价值期望 2.8 直通，分数按 0–4 映射、封顶和取整', () => {
  expect(tier({ valueLevelExpected: 2.8, routineNoiseProb: 0.9 })).toMatchObject({ tier: 'L2', importanceScore: 70 })
  expect(tier({ valueLevelExpected: 2.799 }).tier).toBe('L1')
  expect(tier({ valueLevelExpected: 2.02 }).importanceScore).toBe(51)
  expect(tier({ valueLevelExpected: -1 }).importanceScore).toBe(0)
  expect(tier({ valueLevelExpected: 5 }).importanceScore).toBe(100)
})
it('高置信流水在 0.70 落 L0，噪音或类型低置信保留 L1 并记录理由', () => {
  const noise = { routineNoiseProb: 0.7 }
  expect(tier({ ...noise, routineNoiseConfidence: 0.6 })).toMatchObject({ tier: 'L0', lowConfidence: false })
  expect(tier({ ...noise, routineNoiseConfidence: 0.599 })).toMatchObject({
    tier: 'L1', lowConfidence: true, tierReason: expect.stringContaining('置信度不足'),
  })
  expect(tier({ ...noise, docTypeConfidence: 0.599 }).tier).toBe('L1')
  expect(tier({ routineNoiseProb: 0.699 }).tier).toBe('L1')
  expect(tier({ docType: '行业动态' }, central).tier).toBe('L1')
})

it('纯图解非名单类允许仅凭标题判断且禁止精读，个人/名单/审批结果类仍排除', async () => {
  const infographic = {
    id: 1, sourceId: 'official-shandong' as const, publisher: '山东省住房和城乡建设厅',
    title: '一图读懂 | 《山东省装配式农房建设技术导则》', publishedAt: '2026-05-14',
    bodyStatus: 'media_only', bodyParagraphs: ['不应入模的图注'],
    attachments: [{ name: '长图.jpg', url: 'https://zjt.shandong.gov.cn/a.jpg' }],
    allowedAttachmentHosts: ['zjt.shandong.gov.cn'], contentHash: 'h1',
  }
  const restricted = { ...infographic, title: '关于2026年第46批建筑施工企业安全生产许可证审查意见的公示' }
  const personalImg = { ...infographic, title: '关于公布2026年第23批二级建造师初始注册人员名单的通告' }
  expect(titleOnlyImageEligible(infographic)).toBe(true)
  expect(titleOnlyImageEligible(restricted)).toBe(false)
  expect(titleOnlyImageEligible(personalImg)).toBe(false)

  const env = { MODEL_CALLS_ENABLED: 'true', GOOGLE_API_KEY: 'fixture-gemini' }
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, options) => {
    const body = JSON.parse(String(options?.body))
    const input = JSON.parse(body.input.split('\n').at(-1))
    expect(input).toMatchObject({ title: infographic.title, body: '', attachmentNames: [] })
    return decisionReply(body.questions)
  })
  const client = new AiClient(new Budget(3), env, fetch)
  const decided = await decideArticle(client, infographic as never)
  expect(decided?.value.tier).toBe('L2')
  expect(await decideArticle(client, restricted as never)).toBeNull()
  expect(await decideArticle(client, personalImg as never)).toBeNull()
  expect(fetch).toHaveBeenCalledOnce()

  // 纯图即使判为 L2 也绝不进入精读
  expect(await enrichArticle(client, { ...infographic, ...decided!.value, enrichmentHash: 'eh1' } as never, undefined, fetch)).toBeNull()
  expect(fetch).toHaveBeenCalledOnce()

  // 展示层保留非名单纯图解 decision、清除 ai 和正文；名单纯图仍清除 decision
  const pubInfographic = {
    id: 1, sourceId: 'official-shandong', sourceName: '山东', sourceShortName: '山东', columnId: 'c', columnName: 'c',
    title: infographic.title, publisher: infographic.publisher, originalUrl: 'https://zjt.shandong.gov.cn/1',
    publishedAt: '2026-05-14', collectedAt: '2026-05-14T00:00:00.000Z', excerptParagraphs: ['x'], bodyParagraphs: ['x'],
    bodyStatus: 'media_only', attachments: [],
    decision: { ...decided!.value, provider: 'gemini', model: 'gemini-decision-1', decidedAt: '2026-05-14T00:00:00.000Z' },
    ai: { summary: '不应保留', keyPoints: ['a', 'b'], tags: ['建筑工业化'], importanceScore: 80, importanceReason: 'x',
      eventTopicKey: null, provider: 'gemini', model: 'm', enrichedAt: '2026-05-14T00:00:00.000Z' },
  } as PublicArticle
  applyLimit(pubInfographic)
  expect(pubInfographic.readingLimit).toBe('image')
  expect(pubInfographic.decision?.tier).toBe('L2')
  expect(pubInfographic.officialClassification).toBeUndefined()
  expect(pubInfographic.ai).toBeUndefined()
  expect(pubInfographic.bodyParagraphs).toEqual([])
  expect(readingNotice(pubInfographic)).toBe('图片正文仅依据官网公开标题判断，不进行 AI 精读')

  const pubRestricted = { ...pubInfographic, title: restricted.title } as PublicArticle
  applyLimit(pubRestricted)
  expect(pubRestricted.decision).toBeUndefined()
  expect(pubRestricted.officialClassification).toBeDefined()
})
