import type { Pool } from 'pg'
import { expect, it, vi } from 'vitest'
import { Budget } from '../../src/ai/budget.js'
import { AiClient } from '../../src/ai/client.js'
import { AiError } from '../../src/ai/types.js'
import { decideArticle } from '../../src/ai/decision.js'
import { runAiPipeline } from '../../src/ai/pipeline.js'
import { article, decisionReply, writing, writingReply } from './fixtures.js'

const env = { MODEL_CALLS_ENABLED: 'true', GOOGLE_API_KEY: 'fixture-gemini', OPENAI_API_KEY: 'fixture-openai' }
const keep = (value: unknown) => value

it.each([undefined, 'false', 'TRUE', '0'])('模型开关 %s 禁用判断、写作和 DB', async mode => {
  const disabled = { ...env, MODEL_CALLS_ENABLED: mode }
  const fetch = vi.fn<typeof globalThis.fetch>(), pool = { query: vi.fn(), connect: vi.fn() }
  const client = new AiClient(new Budget(1), disabled, fetch)
  expect(await runAiPipeline({}, { env: disabled, pool: pool as unknown as Pool, fetch }))
    .toEqual({ modelCallsEnabled: false, skipped: true })
  await expect(decideArticle(client, article)).rejects.toThrow('model_disabled')
  await expect(client.generate('daily_brief', '', {}, keep)).rejects.toThrow('model_disabled')
  expect(fetch).not.toHaveBeenCalled()
  expect(pool.query).not.toHaveBeenCalled()
  expect(pool.connect).not.toHaveBeenCalled()
})

it('Gemini 在一笔 v1beta 决策请求中提交四组问题，正文截断、附件名与发文层级入模', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/decisions')
    expect(new Headers(options?.headers).get('x-goog-api-key')).toBe('fixture-gemini')
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', signal: expect.any(AbortSignal) })
    const body = JSON.parse(String(options?.body))
    expect(body.model).toBe('gemini-decision-1')
    const input = JSON.parse(body.input.split('\n').at(-1))
    expect(input).toEqual({ title: article.title, publisher: article.publisher, level: '地市级',
      publishedAt: article.publishedAt, body: '文'.repeat(3100), attachmentNames: ['意见稿.pdf'] })
    expect(body.questions.doc_type).toMatchObject({ type: 'choice', criteria: { 标准规范: expect.any(String) },
      instructions: expect.stringContaining('标准规范 > 政策法规 > 项目与试点 > 公共服务 > 监管与许可 > 行业动态') })
    expect(body.questions.doc_stage.type).toBe('choice')
    expect(body.questions.green_buildings.instructions).toContain('排除小区绿化、公园园林养护')
    expect(body.questions.bim_digital.instructions).toContain('核心主攻领域')
    expect(body.questions.bim_digital.instructions).toContain('顺带提及')
    expect(body.questions.doc_type.criteria.项目与试点).toContain('应用场景或典型案例征集')
    expect(body.questions.bim_digital.instructions).toMatch(/人工智能与大模型.*行业高质量数据集.*示例|示例.*人工智能与大模型.*行业高质量数据集/)
    expect(body.questions.construction_research.instructions).toContain('AI或数据应用场景及典型案例征集')
    expect(body.questions.value_level.criteria[3]).toContain('运行监测或重要行业数据报告')
    expect(body.questions.value_level.criteria[3]).toContain('重点城市')
    expect(Object.values(body.questions).filter(row => (row as { type: string }).type === 'noul')).toHaveLength(15)
    expect(body.questions.value_level).toMatchObject({ type: 'score', criteria: expect.arrayContaining(['纯例行流水']) })
    expect(body.questions.value_level.criteria).toHaveLength(5)
    return decisionReply(body.questions)
  })
  const result = await decideArticle(new AiClient(new Budget(2), env, fetch), {
    ...article, bodyParagraphs: ['文'.repeat(3100)], ...{ column: '脏栏目' },
  })
  expect(result).toMatchObject({ model: 'gemini-decision-1', value: { tier: 'L2', docType: '项目与试点',
    docStage: '征求意见', coreTracks: ['智能建造'], minConfidence: 0.84, valueLevelExpected: 2.5 } })
  expect(fetch).toHaveBeenCalledOnce()
})

it.each(['https://openai.example', 'https://openai.example/v1/'])('仅配置 OpenAI Key 时直接调用 %s 的 v1/decisions', async base => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    expect(String(url)).toBe('https://openai.example/v1/decisions')
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer fixture-openai')
    const body = JSON.parse(String(options?.body))
    expect(body.model).toBe('gpt-6-luna')
    expect(body.questions).toHaveLength(18)
    expect(body.questions).toContainEqual(expect.objectContaining({ name: 'is_routine_noise', type: 'predicate' }))
    expect(body.questions).toContainEqual(expect.objectContaining({ name: 'doc_type', type: 'choice',
      choices: expect.arrayContaining([expect.objectContaining({ value: '标准规范' })]) }))
    expect(body.questions).toContainEqual(expect.objectContaining({ name: 'value_level', type: 'score', levels: expect.arrayContaining([
      { label: '0', description: '纯例行流水' },
    ]) }))
    return decisionReply(body.questions, { core: false, noise: 0.8, score: 1, docType: '监管与许可' })
  })
  expect(await decideArticle(new AiClient(new Budget(2), { ...env, GOOGLE_API_KEY: '', OPENAI_BASE_URL: base }, fetch), article))
    .toMatchObject({ provider: 'openai', value: { tier: 'L0', routineNoiseConfidence: 0.8 } })
  expect(fetch).toHaveBeenCalledOnce()
})

it.each(['rate', 'timeout', 'bad_payload', 'http_error'])('判断主备在 %s 时切换并各计一次调用', async failure => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockImplementationOnce(async () => {
      if (failure === 'timeout') throw new DOMException('fixture', 'TimeoutError')
      if (failure === 'bad_payload') return Response.json({ answers: {} })
      return new Response(null, { status: failure === 'rate' ? 429 : 500 })
    })
    .mockImplementationOnce(async (_url, options) => decisionReply(JSON.parse(String(options?.body)).questions))
  const budget = new Budget(5)
  expect(await decideArticle(new AiClient(budget, env, fetch), article)).toMatchObject({ provider: 'openai' })
  expect(budget.calls).toBe(2)
})
it('OpenAI 可置为主路，决策模型与 Gemini 基址可以定制', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementationOnce(async (_url, options) => decisionReply(JSON.parse(String(options?.body)).questions))
  const client = new AiClient(new Budget(3), { ...env, DECISION_PRIMARY: 'openai', DECISION_OPENAI_MODEL: 'luna-fixture',
    GEMINI_BASE_URL: 'https://google.example/proxy/v1beta/', DECISION_GEMINI_MODEL: 'decision-fixture' }, fetch)
  expect(await decideArticle(client, article)).toMatchObject({ provider: 'gemini', model: 'decision-fixture' })
  expect(String(fetch.mock.calls[0][0])).toBe('https://api.openai.com/v1/decisions')
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).model).toBe('luna-fixture')
  expect(String(fetch.mock.calls[1][0])).toBe('https://google.example/proxy/v1beta/decisions')
})

it('内联扫描件 PDF 上传已停用，直接拒绝且零出站请求', () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  expect(() => new AiClient(new Budget(2), env, fetch)
    .generate('enrich_article', '精读文章', {}, keep, [{ name: '扫描.pdf', data: 'cGRm' }]))
    .toThrow('image_upload_disabled')
  expect(fetch).not.toHaveBeenCalled()
})

it('写作按显式链启用 DeepSeek，非法基址直接走备选', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(writingReply(writing, false))
  const client = new AiClient(new Budget(2), { ...env, WRITING_PROVIDERS: 'gemini,deepseek',
    GEMINI_BASE_URL: 'http://insecure.example', DEEPSEEK_API_KEY: 'fixture-deep' }, fetch)
  expect(await client.generate('daily_brief', '', {}, keep)).toMatchObject({ provider: 'deepseek' })
  expect(fetch).toHaveBeenCalledOnce()
  expect(String(fetch.mock.calls[0][0])).toBe('https://api.deepseek.com/v1/chat/completions')
})

it('调用上限在收到错误后禁止再发备选请求', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 403 }))
  await expect(new AiClient(new Budget(1), env, fetch).generate('cluster_events', '', {}, keep)).rejects.toThrow('budget_exhausted')
  expect(fetch).toHaveBeenCalledOnce()
})

it.each([
  [undefined, undefined, 'gemini-3.8-flash', 'LOW'],
  ['gemini-3.8-flash', 'high', 'gemini-3.8-flash', 'HIGH'],
  ['gemini-3.8-flash', 'XHIGH', 'gemini-3.8-flash', 'LOW'],
  ['gemini-4-hydrogen', undefined, 'gemini-4-hydrogen', 'LOW'],
  ['gemini-4-hydrogen', 'medium', 'gemini-4-hydrogen', 'MEDIUM'],
  ['gemini-4-hydrogen', 'XHIGH', 'gemini-4-hydrogen', 'XHIGH'],
  ['gemini-4-hydrogen', 'MINIMAL', 'gemini-4-hydrogen', 'LOW'],
  ['gemini-3.5-flash-lite', 'LOW', 'gemini-3.5-flash-lite', undefined],
  ['gemini-2.5-flash', 'LOW', 'gemini-2.5-flash', undefined],
])('写作模型 %s 对显式思考级别 %s 发出兼容请求', async (model, configured, requestedModel, thinkingLevel) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => writingReply(writing))
  const client = new AiClient(new Budget(1), { ...env, GEMINI_MODEL: model, GEMINI_THINKING_LEVEL: configured }, fetch)
  await client.generate('enrich_article', '', {}, keep)
  const [url, options] = fetch.mock.calls[0]
  expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/models/' + requestedModel + ':generateContent')
  const generation = JSON.parse(String(options?.body)).generationConfig
  expect(generation.thinkingConfig).toEqual(thinkingLevel ? { thinkingLevel } : undefined)
})

it('模型已完成精读而本地依据校验失败时不再付费调用备选模型', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => writingReply(writing))
  const budget = new Budget(3), client = new AiClient(budget, env, fetch)
  await expect(client.generate('enrich_article', '', {}, () => { throw new AiError('ungrounded') })).rejects.toThrow('ungrounded')
  expect(fetch).toHaveBeenCalledOnce()
  expect(budget.calls).toBe(1)
})

it('cluster_events 使用 120s 超时，其余写作任务保持 35s 超时', async ({ onTestFinished }) => {
  const spy = vi.spyOn(AbortSignal, 'timeout')
  onTestFinished(() => spy.mockRestore())
  const fetch = vi.fn<typeof globalThis.fetch>(async () => writingReply(writing))
  const client = new AiClient(new Budget(4), env, fetch)
  await client.generate('cluster_events', '归组', [], keep)
  await client.generate('enrich_article', '精读', {}, keep)
  expect(spy.mock.calls.map(([ms]) => ms)).toEqual([120_000, 35_000])
})

it('enrich_article 支持 HTTP 200 校验失败后最多 1 次同提供商纠错重试并受统一预算约束', async () => {
  let attempt = 0
  const seenSystems: string[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, options) => {
    attempt++
    const body = JSON.parse(String(options?.body))
    seenSystems.push(body.systemInstruction.parts[0].text)
    return writingReply(attempt === 1 ? { ...writing, summary: 'bad' } : writing)
  })
  const budget = new Budget(5), client = new AiClient(budget, env, fetch)
  const retry = (err: AiError) => err.code === 'ungrounded' || err.code === 'boilerplate_enrichment'
    ? `修正:${err.detail ?? err.code}` : undefined
  const res = await client.generate('enrich_article', '精读指令', {}, raw => {
    if ((raw as { summary: string }).summary === 'bad') throw new AiError('ungrounded', 'date:2026年12月25日')
    return raw
  }, [], retry)
  expect(res).toMatchObject({ provider: 'gemini', value: writing })
  expect(budget.calls).toBe(2)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(seenSystems[0]).not.toContain('纠错重试要求')
  expect(seenSystems[1]).toContain('修正:date:2026年12月25日')

  // 二次仍失败时不回退到备选提供商
  const failFetch = vi.fn<typeof globalThis.fetch>(async () => writingReply(writing))
  const failBudget = new Budget(5)
  let caught: unknown
  try {
    await new AiClient(failBudget, env, failFetch).generate('enrich_article', '精读', {}, () => {
      throw new AiError('boilerplate_enrichment', 'repeats_notice_title')
    }, [], retry)
  } catch (e) { caught = e }
  expect(caught).toMatchObject({ code: 'boilerplate_enrichment', detail: 'repeats_notice_title' })
  expect(failFetch).toHaveBeenCalledTimes(2)
  expect(failBudget.calls).toBe(2)

  // 预算仅剩 1 次时跳过纠错重试并保留原错误与 detail
  const tightFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(writingReply(writing))
  const tightBudget = new Budget(1)
  let tightErr: unknown
  try {
    await new AiClient(tightBudget, env, tightFetch).generate('enrich_article', '精读', {}, () => {
      throw new AiError('ungrounded', 'amount:500万元')
    }, [], retry)
  } catch (e) { tightErr = e }
  expect(tightErr).toMatchObject({ code: 'ungrounded', detail: 'amount:500万元' })
  expect(tightFetch).toHaveBeenCalledOnce()
  expect(tightBudget.calls).toBe(1)
})
