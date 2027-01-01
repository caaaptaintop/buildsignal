import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, readdir, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { acquireLock } from '../../src/scheduler/lock.js'
import { dueSlots } from '../../src/scheduler/slots.js'
import { harness, tempDir } from '../publish/fixture.js'

it('北京时间三班各发一次，起点之前最近班次跨月、跨年', async () => {
  expect(dueSlots(new Date('2026-01-01T06:59:59+08:00'), null)).toEqual(['2025-12-31@20:00'])
  const h = await harness()
  for (const hour of ['07', '12', '20']) {
    h.time('2026-12-10T' + hour + ':00:00')
    const r = await h.run()
    const key = '2026-12-10@' + hour + ':00'
    expect(r).toMatchObject({ status: 'success', triggerReason: 'scheduled', slotKey: key, coveredMissedSlots: [key],
      modelCallsEnabled: false, collect: { blockedAttachments: 0, columns: 11 }, build: { articles: 37 },
      deploy: { verified: true, checks: expect.any(Array) } })
    expect(r.deploy.checks.every(c => c.ok)).toBe(true)
    expect(await h.state()).toMatchObject({ lastSuccessSlotKey: key, lastReceiptId: r.receiptId, lastBuildId: r.build!.buildId,
      lastSuccessAt: r.finishedAt, lastAttemptAt: r.startedAt, lastDeploymentId: r.deploy.deploymentId,
      lastPreviewUrl: r.deploy.previewUrl, consecutiveFailures: 0, nextRetryAt: null, modelCallsEnabled: false })
  }
  expect(h.services.collect).toHaveBeenCalledTimes(3)
  expect((await readFile(join(h.receiptsDir, 'receipts.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(3)
})

it.each([
  ['09:30', ['2026-12-10@07:00']],
  ['15:10', ['2026-12-10@07:00', '2026-12-10@12:00']],
])('昨日 20:00 出刊后休眠至 %s，全量欠班只采集一次', async (hour, slots) => {
  const h = await harness()
  await h.run()
  h.time('2026-12-10T' + hour + ':00')
  expect(await h.run()).toMatchObject({ triggerReason: 'catchup', coveredMissedSlots: slots, slotKey: slots.at(-1), status: 'success' })
  expect((await h.state()).lastSuccessSlotKey).toBe(slots.at(-1))
  expect(h.services.collect).toHaveBeenCalledTimes(2)
})

it('11:55 启动、12:08 完成只覆盖早班，下次独立发布午班', async () => {
  const h = await harness()
  await h.run()
  h.time('2026-12-10T11:55:00')
  const collect = h.services.collect.getMockImplementation()!
  h.services.collect.mockImplementationOnce(n => { h.time('2026-12-10T12:08:00'); return collect(n) })
  expect(await h.run()).toMatchObject({ status: 'success', triggerReason: 'catchup', coveredMissedSlots: ['2026-12-10@07:00'],
    startedAt: '2026-12-10T03:55:00.000Z', finishedAt: '2026-12-10T04:08:00.000Z' })
  expect((await h.state()).lastSuccessSlotKey).toBe('2026-12-10@07:00')
  expect(await h.run()).toMatchObject({ status: 'success', triggerReason: 'scheduled', coveredMissedSlots: ['2026-12-10@12:00'] })
  expect(h.services.deployer.deploy).toHaveBeenCalledTimes(3)
})

it('断网保留成功刊物与标识，按 2/5/15/30/30 分钟重试，联网成功复位', async () => {
  const h = await harness()
  const good = await h.run()
  const old = await h.manifest()
  const error = 'Bearer simulated-private-value'
  let start = new Date('2026-12-10T09:30:00+08:00')
  const clock = () => start
  for (const [i, minutes] of [2, 5, 15, 30, 30].entries()) {
    h.services.collect.mockRejectedValueOnce(new Error(error))
    const failed = await h.run({ clock })
    expect(failed).toMatchObject({ status: 'failed', error: '采集失败' })
    const retryAt = new Date(+start + minutes * 60_000)
    expect(await h.state()).toMatchObject({ lastSuccessSlotKey: good.slotKey, lastBuildId: good.build!.buildId,
      lastSuccessAt: good.finishedAt, lastDeploymentId: good.deploy.deploymentId, consecutiveFailures: i + 1,
      lastReceiptId: failed.receiptId, nextRetryAt: retryAt.toISOString() })
    expect(await h.manifest()).toBe(old)
    start = new Date(+retryAt - 1)
    expect((await h.run({ clock })).status).toBe('skipped_backoff')
    start = retryAt
  }
  const r = await h.run({ clock })
  expect(r.status).toBe('success')
  expect(await h.state()).toMatchObject({ lastSuccessSlotKey: r.slotKey, consecutiveFailures: 0, nextRetryAt: null })
  expect(h.services.build).toHaveBeenCalledTimes(2)
})

it('持锁时并发返回 skipped_locked，手动和强制也不能重复同班', async () => {
  const h = await harness()
  let entered!: () => void, resume!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const waiting = new Promise<void>(resolve => { resume = resolve })
  const collect = h.services.collect.getMockImplementation()!
  h.services.collect.mockImplementationOnce(async n => { entered(); await waiting; return collect(n) })
  const active = h.run({ manual: true })
  await started
  try {
    expect((await h.run({ force: true, statePath: join(h.root, 'preview/state.json') })).status).toBe('skipped_locked')
    expect(JSON.parse(await readFile(join(dirname(h.statePath), 'publish.lock'), 'utf8'))).toMatchObject({ pid: process.pid, slotKey: '2026-12-09@20:00' })
  } finally { resume() }
  expect(await active).toMatchObject({ triggerReason: 'manual', status: 'success' })
  expect((await h.run({ force: true })).status).toBe('skipped_already_published')
  expect(h.services.deployer.deploy).toHaveBeenCalledOnce()
  expect(await h.run({ manual: true, republish: true })).toMatchObject({ status: 'success', triggerReason: 'manual', slotKey: '2026-12-09@20:00' })
  expect((await h.state()).lastSuccessSlotKey).toBe('2026-12-09@20:00')
  expect((await h.run()).status).toBe('skipped_already_published')
})

it('死 PID 自动回收，超过 90 分钟的活 PID 失去提交与解锁权', async () => {
  const dir = await tempDir()
  const path = join(dir, 'publish.lock')
  await writeFile(path, JSON.stringify({ pid: 2_000_000_000, startedAt: new Date().toISOString(), slotKey: null }))
  const now = new Date()
  const first = acquireLock(path, '2026-12-09@20:00', now)!
  expect(first).toBeTruthy()
  expect(acquireLock(path, null, new Date(+now + 90 * 60_000))).toBeNull()
  const second = acquireLock(path, null, new Date(+now + 90 * 60_000 + 1))!
  expect(() => first.owned(() => 1)).toThrow()
  first.release()
  expect(second.owned(() => 1)).toBe(1)
  second.release()
})

it('无效的模型开关在读状态、创建锁及副作用前拒绝', async () => {
  const h = await harness()
  vi.stubEnv('MODEL_CALLS_ENABLED', 'yes')
  try {
    await expect(h.run()).rejects.toThrow('MODEL_CALLS_ENABLED 仅支持 true 或 false')
    expect(await readdir(h.root)).toEqual([])
    expect(h.services.collect).not.toHaveBeenCalled()
    expect(h.services.runAiPipeline).not.toHaveBeenCalled()
  } finally { vi.unstubAllEnvs() }
})

it('续跑状态新增字段非法时拒绝，旧状态仍可读取', async () => {
  const h = await harness()
  await mkdir(dirname(h.statePath), { recursive: true })
  await writeFile(h.statePath, JSON.stringify({ lastSuccessSlotKey: null, collectionCompletedAt: 123 }))
  await expect(h.run()).rejects.toThrow('调度状态无效')
  await writeFile(h.statePath, JSON.stringify({ lastSuccessSlotKey: null }))
  expect((await h.run()).status).toBe('success')
})
it('无成功历史时，首班失败后睡过午班仍保留最早欠班', async () => {
  const h = await harness()
  h.time('2026-12-10T07:00:00')
  h.services.collect.mockRejectedValueOnce(new Error('offline'))
  expect((await h.run()).status).toBe('failed')
  h.time('2026-12-10T12:02:00')
  expect(await h.run()).toMatchObject({ status: 'success', triggerReason: 'catchup',
    coveredMissedSlots: ['2026-12-10@07:00', '2026-12-10@12:00'] })
  expect((await h.state()).lastSuccessSlotKey).toBe('2026-12-10@12:00')
})

it('后续阶段失败在同班 90 分钟内续跑，跳过已完成采集', async () => {
  const h = await harness()
  h.services.build.mockRejectedValueOnce(new Error('构建暂时失败'))
  const failed = await h.run()
  expect(failed.status).toBe('failed')
  expect(await h.state()).toMatchObject({ collectionCompletedSlotKey: failed.slotKey, collectionCompletedAt: expect.any(String) })
  h.time('2026-12-09T20:03:00')
  const resumed = await h.run()
  expect(resumed).toMatchObject({ status: 'success', resumed: true, collect: null })
  expect(h.services.collect).toHaveBeenCalledOnce()
  expect(await h.state()).toMatchObject({ collectionCompletedSlotKey: null, collectionCompletedAt: null })
})

it('页数不足时重新采集，手动跳过采集的失败不清掉续跑进度', async () => {
  const h = await harness()
  h.services.build.mockRejectedValue(new Error('构建暂时失败'))
  await h.run()
  h.time('2026-12-09T20:10:00')
  await h.run({ manual: true, skipCollect: true, force: true })
  expect(await h.state()).toMatchObject({ collectionCompletedAt: expect.any(String), collectionCompletedMaxPages: 1 })
  h.services.build.mockReset()
  h.time('2026-12-09T20:40:00')
  expect((await h.run({ maxPages: 2 })).resumed).toBe(false)
  expect(h.services.collect).toHaveBeenCalledTimes(2)
})

it('续跑超过 90 分钟或跨班次会重新采集', async () => {
  const h = await harness()
  h.services.build.mockRejectedValueOnce(new Error('构建暂时失败'))
  await h.run()
  h.time('2026-12-09T21:31:00')
  const retry = await h.run()
  expect(retry).toMatchObject({ status: 'success', resumed: false })
  expect(h.services.collect).toHaveBeenCalledTimes(2)
})

it('四个独立进程竞争同一死锁，只有一个可进入发布区', async () => {
  const root = await tempDir()
  const path = join(root, 'publish.lock')
  const worker = join(root, 'contender.mjs')
  const moduleUrl = new URL('../../src/scheduler/lock.ts', import.meta.url)
  await writeFile(worker, [
    'import { acquireLock } from ' + JSON.stringify(moduleUrl.href),
    'const owner = acquireLock(process.argv[2], null)',
    'process.on("message", () => { owner?.release(); process.disconnect() })',
    'process.send(Boolean(owner))',
  ].join('\n'))
  await writeFile(path, JSON.stringify({ pid: 2_000_000_000, startedAt: new Date().toISOString(), slotKey: null }))
  const contenders = Array.from({ length: 4 }, () => fork(worker, [path], { cwd: root, execArgv: [], silent: true }))
  const exited = contenders.map(child => once(child, 'exit'))
  try {
    const owners = await Promise.all(contenders.map(child => once(child, 'message')))
    expect(owners.filter(([won]) => won)).toHaveLength(1)
  } finally {
    for (const child of contenders) if (child.connected) child.send('release')
    await Promise.all(exited)
  }
})

it('高频跳过态不写独立回执文件也不追加 receipts.jsonl；真实写入时清理超 30 天旧回执并保留 jsonl', async () => {
  const h = await harness()
  const first = await h.run()
  expect(first.status).toBe('success')
  const beforeFiles = (await readdir(h.receiptsDir)).sort()
  expect(beforeFiles).toEqual([first.receiptId + '.json', 'receipts.jsonl'])

  const skipped = await h.run()
  expect(skipped.status).toBe('skipped_already_published')
  expect((await readdir(h.receiptsDir)).sort()).toEqual(beforeFiles)
  expect((await readFile(join(h.receiptsDir, 'receipts.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1)

  const staleUuid = '00000000-0000-4000-8000-000000000001.json'
  const stalePath = join(h.receiptsDir, staleUuid)
  const nonUuidPath = join(h.receiptsDir, 'manual-note.json')
  await writeFile(stalePath, '{"stale":true}\n')
  await writeFile(nonUuidPath, '{"keep":true}\n')
  const past = new Date(Date.now() - 31 * 24 * 60 * 60_000)
  await utimes(stalePath, past, past)
  await utimes(nonUuidPath, past, past)

  h.time('2026-12-10T07:00:00')
  const second = await h.run()
  expect(second.status).toBe('success')
  const afterFiles = (await readdir(h.receiptsDir)).sort()
  expect(afterFiles).not.toContain(staleUuid)
  expect(afterFiles).toContain('manual-note.json')
  expect(afterFiles).toContain(first.receiptId + '.json')
  expect(afterFiles).toContain(second.receiptId + '.json')
  expect(afterFiles).toContain('receipts.jsonl')
  expect((await readFile(join(h.receiptsDir, 'receipts.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(2)
})

it('publishIssue 内层抛出 LostLockError 时原样透传为失锁而不记录退避', async () => {
  const h = await harness()
  h.services.build.mockRejectedValueOnce(new (await import('../../src/scheduler/lock.js')).LostLockError('lost'))
  const r = await h.run()
  expect(r).toMatchObject({ status: 'failed', error: '本次发布锁已失效' })
  await expect(h.state()).rejects.toMatchObject({ code: 'ENOENT' })
})
