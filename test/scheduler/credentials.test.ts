import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { publisherCredentials, references } from '../../src/scheduler/credentials.js'
import { acquireLock } from '../../src/scheduler/lock.js'
import { resumeCredentials } from '../../src/scheduler/tick.js'
import { harness } from '../publish/fixture.js'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawnSync: spawn,
}))
afterEach(() => { spawn.mockReset(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

const refs = references(true)
function result(index: number) { return { status: 0, stdout: 'fixture-' + index } }
async function blocked() {
  const h = await harness()
  const dir = dirname(h.statePath)
  mkdirSync(dir, { recursive: true })
  const before = { lastSuccessSlotKey: '2026-12-28@20:00', consecutiveFailures: 1, nextRetryAt: '2026-12-29T07:02:23+08:00', extra: 123 }
  const raw = JSON.stringify({ ...before, credentialsBlocked: true })
  writeFileSync(h.statePath, raw)
  return { ...h, dir, before, raw }
}

it('验证两条生产凭据并原样备份，只清除阻断标记，重复运行不再取密', async () => {
  const h = await blocked()
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce(result(1))
  const backup = resumeCredentials(h.root)!
  expect(readFileSync(backup, 'utf8')).toBe(h.raw)
  expect(statSync(backup).mode & 0o777).toBe(0o600)
  expect(await h.state()).toEqual(h.before)
  expect(resumeCredentials(h.root)).toBeNull()
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(readdirSync(h.dir).filter(f => f.endsWith('.bak'))).toHaveLength(1)
})
it('锁被占用或第二条取密失败时不备份、不清除阻断', async () => {
  const h = await blocked()
  const lock = acquireLock(join(h.dir, 'publish.lock'), null)!
  try { expect(() => resumeCredentials(h.root)).toThrow('发布锁被占用') } finally { lock.release() }
  expect(spawn).not.toHaveBeenCalled()
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce({ status: 1 })
  expect(() => resumeCredentials(h.root)).toThrow('凭据核验失败')
  expect(readFileSync(h.statePath, 'utf8')).toBe(h.raw)
  expect(readdirSync(h.dir)).not.toContain('publish.lock')
  expect(readdirSync(h.dir).filter(f => f.endsWith('.bak'))).toHaveLength(0)
})
it('拒绝损坏的调度状态或非布尔阻断标记', async () => {
  const h = await blocked()
  for (const raw of ['{}', '{"lastSuccessSlotKey":null,"credentialsBlocked":"true"}']) {
    writeFileSync(h.statePath, raw)
    expect(() => resumeCredentials(h.root)).toThrow('调度状态无效')
    expect(readFileSync(h.statePath, 'utf8')).toBe(raw)
  }
  expect(spawn).not.toHaveBeenCalled()
})
it('只调用发布服务账号，不向子进程传递其他凭据', () => {
  vi.stubEnv('OP_SERVICE_ACCOUNT_TOKEN', 'unrelated')
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce(result(1))
  expect(publisherCredentials(true)).toEqual({ CLOUDFLARE_API_TOKEN: 'fixture-0', GOOGLE_API_KEY: 'fixture-1' })
  expect(spawn.mock.calls.map(c => c[1])).toEqual([
    ['publish', 'get', refs.CLOUDFLARE_OP_ENTRY], ['publish', 'get', refs.GOOGLE_OP_ENTRY],
  ])
  for (const [exe, , options] of spawn.mock.calls) {
    expect(exe).toMatch(/\/.local\/bin\/capx-credential$/)
    expect(options.env).toEqual({})
  }
})
it.each([{ status: 1, stderr: 'authorization denied fixture-secret' }, { status: 0, stdout: 'invalid value' }])(
  '拒绝授权或响应格式错误不暴露原文', error => {
    spawn.mockReturnValueOnce(error)
    expect(() => publisherCredentials(false)).toThrow(/^凭据核验失败$/)
    expect(spawn).toHaveBeenCalledTimes(1)
  })
it('取密超时按退避自动重试，成功后清零，不泄露部分结果', async () => {
  vi.stubEnv('PUBLISH_CREDENTIALS', '1password')
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  vi.stubEnv('CLOUDFLARE_API_TOKEN', 'original')
  const h = await harness()
  const timeout = { status: null, error: { code: 'ETIMEDOUT' }, stderr: 'fixture-secret' }
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce(timeout).mockReturnValueOnce(timeout)
  const failed = await h.run()
  expect(failed).toMatchObject({ status: 'failed', error: '1Password 取密超时，将自动重试' })
  expect(JSON.stringify(failed)).not.toContain('fixture-')
  expect(process.env.CLOUDFLARE_API_TOKEN).toBe('original')
  expect(await h.state()).not.toHaveProperty('credentialsBlocked')
  h.time('2026-12-09T20:01:59')
  expect((await h.run()).status).toBe('skipped_backoff')
  expect(spawn).toHaveBeenCalledTimes(2)
  h.time('2026-12-09T20:02:00')
  expect((await h.run()).status).toBe('failed')
  expect((await h.state()).nextRetryAt).toBe('2026-12-09T12:07:00.000Z')
  expect(h.services.collect).not.toHaveBeenCalled()
  h.time('2026-12-09T20:07:00')
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce(result(1))
  expect((await h.run()).status).toBe('success')
  expect(await h.state()).toMatchObject({ consecutiveFailures: 0, nextRetryAt: null })
})
it('采集失败后遇到 CLI 和钥匙串故障，跨班重验通过才合并补发', async () => {
  vi.stubEnv('PUBLISH_CREDENTIALS', '1password')
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  const h = await harness()
  h.time('2027-01-01T07:00:00')
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce(result(1))
  h.services.collect.mockRejectedValueOnce(new Error('offline'))
  expect((await h.run()).error).toBe('采集失败')
  h.time('2027-01-01T07:09:00')
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce({ status: 7, stderr: 'fixture-secret' })
  const failed = await h.run()
  expect(failed).toMatchObject({ status: 'failed', errorReason: 'op_cli_failed' })
  expect(JSON.stringify(failed)).not.toContain('fixture-')
  expect(await h.state()).toMatchObject({ nextRetryAt: '2026-12-31T23:14:00.000Z' })
  h.time('2027-01-01T07:13:59')
  expect((await h.run()).status).toBe('skipped_backoff')
  h.time('2027-01-01T07:14:00')
  spawn.mockReturnValueOnce({ status: 2 })
  expect(await h.run()).toMatchObject({ status: 'failed', errorReason: 'keychain_unavailable' })
  expect(await h.state()).not.toHaveProperty('credentialsBlocked')
  expect(h.services.collect).toHaveBeenCalledTimes(1)
  expect(h.services.deployer.deploy).not.toHaveBeenCalled()
  h.time('2027-01-01T12:00:00')
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce(result(1))
  expect(await h.run()).toMatchObject({ status: 'success', coveredMissedSlots: ['2027-01-01@07:00', '2027-01-01@12:00'] })
  expect(await h.state()).toMatchObject({ consecutiveFailures: 0, nextRetryAt: null })
  expect((await h.run()).status).toBe('skipped_already_published')
})
it('只复核 Cloudflare 不能解除双凭据阻断，完整复核通过后才恢复', async () => {
  vi.stubEnv('PUBLISH_CREDENTIALS', '1password')
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  const h = await harness()
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce({ status: 10 })
  expect(await h.run()).toMatchObject({ status: 'failed', errorReason: 'item' })
  spawn.mockReturnValueOnce(result(0))
  expect((await h.run({ manual: true, force: true, skipEnrich: true })).status).toBe('success')
  expect(spawn).toHaveBeenCalledTimes(3)
  expect((await h.state()).credentialsBlocked).toBe(true)
  h.time('2026-12-10T07:00:00')
  expect((await h.run()).status).toBe('skipped_backoff')
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce({ status: 7 })
  expect((await h.run({ manual: true, force: true })).status).toBe('failed')
  expect((await h.state()).credentialsBlocked).toBe(true)
  spawn.mockReturnValueOnce(result(0)).mockReturnValueOnce(result(1))
  expect(resumeCredentials(h.root)).toBeTruthy()
  expect(await h.state()).not.toHaveProperty('credentialsBlocked')
  expect(await h.state()).not.toHaveProperty('blockedNeedsGoogle')
})
it.each([1, 6, 10, 11, 99])('核验失败 %i 后只允许人工重试，核验通过后恢复', async status => {
  vi.stubEnv('PUBLISH_CREDENTIALS', '1password')
  vi.stubEnv('MODEL_CALLS_ENABLED', 'false')
  const h = await harness()
  spawn.mockReturnValueOnce({ status, stderr: 'authorization denied fixture-secret' })
  expect(await h.run()).toMatchObject({ status: 'failed', error: '1Password 凭据核验失败，自动重试已暂停' })
  h.time('2026-12-10T08:00:00')
  expect((await h.run()).status).toBe('skipped_backoff')
  expect(h.services.collect).not.toHaveBeenCalled()
  expect(spawn).toHaveBeenCalledTimes(1)
  spawn.mockReturnValueOnce({ status: null, error: { code: 'ETIMEDOUT' } })
  expect((await h.run({ manual: true, force: true })).status).toBe('failed')
  expect((await h.state()).credentialsBlocked).toBe(true)
  spawn.mockReturnValueOnce(result(0))
  expect((await h.run({ manual: true, force: true })).status).toBe('success')
  expect(await h.state()).not.toHaveProperty('credentialsBlocked')
})
it('只在出刊时读凭据，发布结束恢复环境，空班和预演不取密', async () => {
  vi.stubEnv('PUBLISH_CREDENTIALS', '1password')
  vi.stubEnv('MODEL_CALLS_ENABLED', 'false')
  vi.stubEnv('CLOUDFLARE_API_TOKEN', 'original')
  const h = await harness()
  expect((await h.run({ dryRun: true })).status).toBe('dry_run')
  expect(spawn).not.toHaveBeenCalled()
  spawn.mockReturnValueOnce(result(0))
  const deploy = h.services.deployer.deploy.getMockImplementation()!
  h.services.deployer.deploy.mockImplementationOnce(async options => {
    expect(process.env.CLOUDFLARE_API_TOKEN).toBe('fixture-0')
    return deploy(options)
  })
  expect((await h.run()).status).toBe('success')
  expect(process.env.CLOUDFLARE_API_TOKEN).toBe('original')
  expect((await h.run()).status).toBe('skipped_already_published')
  expect(spawn).toHaveBeenCalledTimes(1)
})

it.each([
  ['GOOGLE_OP_ENTRY', refs.CLOUDFLARE_OP_ENTRY],
  ['CLOUDFLARE_OP_ENTRY', refs.GOOGLE_OP_ENTRY!],
  ['GEMINI_BASE_URL', 'https://example.invalid'],
])('拒绝错误的发布凭据绑定 %s', (key, value) => {
  vi.stubEnv(key, value)
  expect(() => publisherCredentials(true)).toThrow('凭据核验失败')
  expect(spawn).not.toHaveBeenCalled()
})
