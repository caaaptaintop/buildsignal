import { createHash, randomUUID } from 'node:crypto'
import { access, chmod, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { domainTags } from '../../src/contracts/index.js'
import { tagSlugs } from '../../src/site/ai.js'
import { createSafeFetcher } from '../../src/shared/http.js'
import { classifyWranglerError, PagesDeployError, WranglerPagesDeployer } from '../../src/publish/pages.js'
import { readManifest, stageAcceptedIssue } from '../../src/publish/manifest.js'
import { blocksCollection, publishIssue, shouldStopRepair, type Publication } from '../../src/publish/pipeline.js'
import { LostLockError } from '../../src/scheduler/lock.js'
import { verifyRemoteDeployment } from '../../src/publish/verify.js'
import { buildSite } from '../../src/site/build.js'
import { aiSuccess, deploymentId, harness, m3Snapshot, previewUrl, siteResponse, snapshot, tempDir } from './fixture.js'

afterEach(() => vi.unstubAllEnvs())

it.each(['column_failed', 'fetch_failed', 'storage', 'build', 'privacy', 'deploy', 'buildId', 'feed'] as const)(
  '%s 失败保留上一期与成功班次，完整回执脱敏，重试后才替换', async failure => {
    const h = await harness()
    const previous = await h.run()
    const manifest = await h.manifest()
    h.time('2026-12-10T07:00:00')
    const marker = 'simulated-private-value'
    const secret = new Error('token=' + marker + '\nAuthorization: Bearer ' + marker)
    if (failure === 'column_failed' || failure === 'storage' || failure === 'fetch_failed') {
      const summary = previous.collect!
      h.services.collect.mockResolvedValueOnce({ ...summary, storageFailed: failure === 'storage', fetchFailures: Number(failure === 'fetch_failed'),
        counts: { ...summary.counts, column_failed: Number(failure === 'column_failed') } })
    }
    if (failure === 'build') h.services.build.mockRejectedValueOnce(secret)
    if (failure === 'privacy') h.services.verifyPrivacy.mockRejectedValueOnce(new Error('出刊隐私核验失败'))
    if (failure === 'deploy') h.services.deployer.deploy.mockRejectedValueOnce(secret)
    const normal = h.services.fetcher.getMockImplementation()!
    if (failure === 'buildId' || failure === 'feed') {
      h.services.fetcher.mockImplementation(async (url, init) => {
        if (failure === 'buildId' && String(url).endsWith('build-manifest.json')) return new Response(manifest)
        if (failure === 'feed' && String(url).endsWith('/feed.xml')) return new Response(marker, { status: 500 })
        return normal(url, init)
      })
    }
    const failed = await h.run()
    expect(failed).toMatchObject({ slotKey: '2026-12-10@07:00', coveredMissedSlots: ['2026-12-10@07:00'],
      modelCallsEnabled: false, status: 'failed', deploy: { verified: false } })
    if (failure === 'feed' || failure === 'buildId') {
      expect(failed.deploy).toMatchObject({ deploymentId, previewUrl })
      expect(failed.deploy.checks.filter(c => !c.ok)).toMatchObject([{ path: failure === 'feed' ? '/feed.xml' : '/build-manifest.json' }])
    } else if (failure !== 'deploy') expect(h.services.deployer.deploy).toHaveBeenCalledOnce()
    if (failure === 'privacy') expect(failed).toMatchObject({ error: '隐私核验失败', errorReason: '出刊隐私核验失败' })
    expect(await h.manifest()).toBe(manifest)
    expect(await h.state()).toMatchObject({ lastSuccessSlotKey: previous.slotKey, consecutiveFailures: 1, lastBuildId: previous.build!.buildId })
    expect((await h.run()).status).toBe('skipped_backoff')
    const persisted = JSON.parse(await readFile(join(h.receiptsDir, failed.receiptId + '.json'), 'utf8'))
    expect(persisted).toEqual(failed)
    const log = await readFile(join(h.receiptsDir, 'receipts.jsonl'), 'utf8')
    expect(log).not.toContain(marker)
    expect(log).not.toContain('Bearer')
    expect(log.trim().split('\n').map(s => JSON.parse(s))).toContainEqual({ ...failed,
      deploy: { ...failed.deploy, deploymentId: null, previewUrl: null } })
    expect(log).not.toContain(deploymentId)
    expect(log).not.toContain(previewUrl)
    h.services.fetcher.mockImplementation(normal)
    expect(await h.run({ force: true })).toMatchObject({ triggerReason: 'manual', status: 'success' })
    expect(await h.manifest()).not.toBe(manifest)
    expect(await readdir(join(h.root, 'var/builds'))).toEqual([])
  })

it('直接复用首刊只上传清单校验通过的文件，额外附件和隐藏配置不会入包', async () => {
  const h = await harness()
  await h.run()
  const manifest = await h.manifest()
  await writeFile(join(h.outDir, 'extra.pdf'), 'fixture')
  await writeFile(join(h.outDir, '.env'), 'fixture')
  h.time('2026-12-10T07:00:00')
  const deploy = h.services.deployer.deploy.getMockImplementation()!
  h.services.deployer.deploy.mockImplementationOnce(async options => {
    const files = await readdir(options.outDir, { recursive: true })
    expect(files).not.toContain('extra.pdf')
    expect(files).not.toContain('.env')
    expect(await readFile(join(options.outDir, 'build-manifest.json'), 'utf8')).toBe(manifest)
    return deploy(options)
  })
  expect(await h.run({ skipCollect: true, skipBuild: true })).toMatchObject({ status: 'success', collect: null })
  expect(h.services.build).toHaveBeenCalledOnce()
  expect(h.services.collect).toHaveBeenCalledOnce()
  expect(await h.manifest()).toBe(manifest)
  h.time('2026-12-10T12:00:00')
  await writeFile(join(h.outDir, 'feed.xml'), 'invalid')
  expect(await h.run({ skipCollect: true, skipBuild: true })).toMatchObject({ status: 'failed', error: '复用本地刊物失败' })
  expect(h.services.deployer.deploy).toHaveBeenCalledTimes(2)
})

it.each(['ok', 'throw', 'partial', 'budget'] as const)('M3 依序采集、增强和构建，%s 产出脱敏回执并推进班次', async outcome => {
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  const h = await harness()
  const marker = 'simulated-private-value'
  if (outcome === 'throw') h.services.runAiPipeline.mockRejectedValueOnce(new Error(marker))
  if (outcome === 'partial') h.services.runAiPipeline.mockResolvedValueOnce({ ...aiSuccess, errors: { [marker]: 1 }, models: { [marker]: 3 } })
  if (outcome === 'budget') h.services.runAiPipeline.mockResolvedValueOnce({ ...aiSuccess, budgetExhausted: true, articleLimitReached: true })
  const receipt = await h.run()
  expect(receipt).toMatchObject({ status: 'success', modelCallsEnabled: true, ai: {
    degraded: outcome !== 'ok', failed: outcome === 'throw' || outcome === 'partial', budgetExhausted: outcome === 'budget',
  }, deploy: { verified: true } })
  expect(h.services.runAiPipeline).toHaveBeenCalledOnce()
  expect(h.services.collect.mock.invocationCallOrder[0]).toBeLessThan(h.services.runAiPipeline.mock.invocationCallOrder[0])
  expect(h.services.runAiPipeline.mock.invocationCallOrder[0]).toBeLessThan(h.services.build.mock.invocationCallOrder[0])
  expect(await h.state()).toMatchObject({ modelCallsEnabled: true, consecutiveFailures: 0, lastSuccessSlotKey: receipt.slotKey })
  expect(await readFile(join(h.receiptsDir, receipt.receiptId + '.json'), 'utf8')).not.toContain(marker)
})

it.each([
  { mode: undefined, dryRun: false, skipEnrich: false },
  { mode: 'false', dryRun: false, skipEnrich: false },
  { mode: 'true', dryRun: false, skipEnrich: true },
  { mode: 'true', dryRun: true, skipEnrich: false },
])('模式 $mode、dryRun=$dryRun、skipEnrich=$skipEnrich 时无 AI 调用', async ({ mode, dryRun, skipEnrich }) => {
  vi.stubEnv('MODEL_CALLS_ENABLED', mode)
  const h = await harness()
  const receipt = await h.run({ dryRun, skipEnrich })
  expect(receipt).toMatchObject({ status: dryRun ? 'dry_run' : 'success', modelCallsEnabled: mode === 'true' })
  if (mode === 'true') expect(receipt.ai).toBeNull()
  else expect(receipt).not.toHaveProperty('ai')
  expect(h.services.runAiPipeline).not.toHaveBeenCalled()
  if (dryRun) {
    expect(h.services.collect).not.toHaveBeenCalled()
    expect(h.services.build).not.toHaveBeenCalled()
    expect(h.services.deployer.deploy).not.toHaveBeenCalled()
  }
})

it('M3 复用原刊时仍按独立增强开关运行，拒绝不一致的刊物模式', async () => {
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  const h = await harness()
  const first = await h.run()
  expect(first.status).toBe('success')
  h.time('2026-12-10T07:00:00')
  expect(await h.run({ skipBuild: true })).toMatchObject({ status: 'success', ai: { degraded: false }, build: first.build })
  expect(h.services.runAiPipeline).toHaveBeenCalledTimes(2)
  expect(h.services.build).toHaveBeenCalledOnce()
  h.time('2026-12-10T12:00:00')
  vi.stubEnv('MODEL_CALLS_ENABLED', 'false')
  expect(await h.run({ skipBuild: true })).toMatchObject({ status: 'failed', error: '复用本地刊物失败', collect: null })
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  h.services.build.mockImplementationOnce(async outDir => { await buildSite(snapshot, { outDir }) })
  expect(await h.run({ force: true, skipEnrich: true })).toMatchObject({ status: 'failed', error: '构建失败' })
  expect(h.services.deployer.deploy).toHaveBeenCalledTimes(2)
})

it('M3 清单允许实际生成的分页和详情，拒绝其他文件、假布尔值及目录符号链接', async () => {
  const root = await tempDir()
  const source = join(root, 'site')
  const path = join(source, 'build-manifest.json')
  await buildSite(m3Snapshot, { outDir: source, pageSize: 1 })
  const manifest = await readManifest(path)
  expect(manifest.routes).toEqual(expect.arrayContaining(['sources/index.html', 'about/index.html', 'search/page/2/index.html', 'tags/quality-safety/page/2/index.html',
    'featured/page/2/index.html']))
  for (const tag of domainTags) expect(manifest.routes).toContain(`tags/${tagSlugs[tag]}/index.html`)
  const { sourceId, columnId } = m3Snapshot.articles[0]
  expect(manifest.routes).toContain(`sources/${sourceId}/page/2/index.html`)
  expect(manifest.routes).not.toContain(`sources/${sourceId}/${columnId}/index.html`)
  expect(await stageAcceptedIssue(source, join(root, 'valid'))).toEqual(manifest)
  for (const extra of ['sources/index.html/extra', 'daily/2026-01-01/archive.pdf', 'tags/unknown/index.html', 'tags/policy-regulations/index.html',
    `sources/${sourceId}/${columnId}/index.html`, 'clusters/../../index.html', 'featured/index.html\n', 'assets/extra.svg']) {
    const files = [...manifest.files, { ...manifest.files[0], path: extra }]
    await writeFile(path, JSON.stringify({ ...manifest, counts: { ...manifest.counts, files: files.length + 1 }, files }))
    await expect(stageAcceptedIssue(source, join(root, 'invalid'))).rejects.toThrow('清单含非出刊文件')
  }
  const substitutedSvg = '<svg><rect width="1" height="1"/></svg>'
  const files = manifest.files.map(f => f.path === 'favicon.svg' ? {
    ...f, bytes: Buffer.byteLength(substitutedSvg), sha256: createHash('sha256').update(substitutedSvg).digest('hex'),
  } : f)
  await writeFile(path, JSON.stringify({ ...manifest, files }))
  await expect(readManifest(path)).rejects.toThrow('清单品牌资源与内置 SVG 不一致')
  await writeFile(path, JSON.stringify({ ...manifest, counts: { ...manifest.counts, files: manifest.counts.files - 1 },
    routes: manifest.routes.filter(route => route !== 'favicon.svg'), files: manifest.files.filter(f => f.path !== 'favicon.svg') }))
  await expect(readManifest(path)).rejects.toThrow('清单品牌资源不完整')
  await writeFile(path, JSON.stringify({ ...manifest, modelCallsEnabled: 'true' }))
  await expect(readManifest(path)).rejects.toThrow('本地构建清单无效')
  await writeFile(path, JSON.stringify(manifest))
  await rename(join(source, 'daily'), join(root, 'elsewhere'))
  await symlink(join(root, 'elsewhere'), join(source, 'daily'))
  await expect(stageAcceptedIssue(source, join(root, 'linked'))).rejects.toThrow('清单文件类型异常')
})

it('核验器只请求清单规定的文本路由，接受 Pages 同源规范化，逐项拒绝伪产物', async () => {
  const h = await harness()
  await h.run()
  const manifest = await readManifest(join(h.outDir, 'build-manifest.json'))
  const first = '/' + manifest.routes.find(p => p.startsWith('articles/'))
  const expected = ['/build-manifest.json', '/', '/page/2/index.html', first, '/feed.xml', '/search/index.html', '/search-index.json',
    '/assets/search-data.js', '/assets/search.js', '/assets/site.js', '/assets/style.css', '/about/index.html',
    '/assets/logo.svg', '/favicon.svg']
  const base = 'https://buildsignal.capx-ai.com'
  const requested: string[] = []
  const good = await verifyRemoteDeployment(base, manifest, async (input, init) => {
    const u = new URL(String(input))
    expect(init).toMatchObject({ redirect: 'manual', credentials: 'omit' })
    expect(u.origin).toBe(base)
    requested.push(u.pathname)
    if (u.pathname.endsWith('/index.html')) return new Response(null, { status: 308, headers: { location: './' } })
    return siteResponse(u.pathname, await readFile(join(h.outDir, u.pathname.endsWith('/') ? u.pathname + 'index.html' : u.pathname), 'utf8'))
  })
  expect(good.verified).toBe(true)
  expect(good.checks.map(c => c.path)).toEqual(expected)
  expect(requested.some(p => /\.pdf$/i.test(p))).toBe(false)
  await expect(verifyRemoteDeployment('https://sbuilding.capx-ai.com', manifest, vi.fn())).rejects.toThrow('核验地址须为 Pages 或正式站点的 HTTPS 根地址')
  const legacy = { ...manifest, routes: manifest.routes.filter(p => p !== 'favicon.svg'),
    counts: { ...manifest.counts, files: manifest.counts.files - 2 }, files: manifest.files.filter(f => !f.path.endsWith('.svg')) }
  const old = await verifyRemoteDeployment(base, legacy, async input => {
    const path = new URL(String(input)).pathname
    if (path === '/build-manifest.json') return new Response(JSON.stringify(legacy))
    const body = await readFile(join(h.outDir, path === '/' ? 'index.html' : path), 'utf8')
    return siteResponse(path, path === '/' ? body.replace(/<a class="brand"[^>]*>.+?<\/a>/, '<a class="brand" href="index.html">住建动态站</a>') : body)
  })
  expect(old.verified).toBe(true)
  expect(old.checks.map(c => c.path)).toEqual(expected.slice(0, -2))
  const resp = new Map([
    ['/build-manifest.json', JSON.stringify({ ...manifest, modelCallsEnabled: true })], ['/', '住建动态站'],
    ['/page/2/index.html', 'fallback'], [first, '详情'], ['/feed.xml', '<rss/>'], ['/search/index.html', 'fallback'],
    ['/search-index.json', '[]'],
  ])
  const bad = await verifyRemoteDeployment(base, manifest, async input => new Response(resp.get(new URL(String(input)).pathname)), 0)
  expect(bad.checks.map(c => [c.path, c.ok])).toEqual(expected.map(p => [p, false]))
  expect(bad.verified).toBe(false)
  const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://other.invalid/file.pdf' } }))
  expect((await verifyRemoteDeployment(base, manifest, redirect, 0)).verified).toBe(false)
  expect(redirect).toHaveBeenCalledTimes(expected.length * 3)
})

it('远端核验并发执行且只重试未通过检查，结果保持清单顺序', async () => {
  const h = await harness()
  await h.run()
  const manifest = await readManifest(join(h.outDir, 'build-manifest.json'))
  const calls = new Map<string, number>()
  const fetcher = async (input: URL | RequestInfo, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    calls.set(path, (calls.get(path) ?? 0) + 1)
    if (path === '/feed.xml' && calls.get(path) === 1) return new Response('暂未传播', { status: 503 })
    return siteResponse(path, await readFile(join(h.outDir, path === '/' ? 'index.html' : path), 'utf8'))
  }
  const result = await verifyRemoteDeployment(previewUrl, manifest, fetcher, 0)
  expect(result.verified).toBe(true)
  expect(calls.get('/feed.xml')).toBe(2)
  expect([...calls].filter(([path]) => path !== '/feed.xml').every(([, count]) => count === 1)).toBe(true)
  const first = '/' + manifest.routes.find(path => path.startsWith('articles/'))
  expect(result.checks.map(check => check.path)).toEqual(['/build-manifest.json', '/', '/page/2/index.html',
    first, '/feed.xml', '/search/index.html', '/search-index.json',
    '/assets/search-data.js', '/assets/search.js', '/assets/site.js', '/assets/style.css', '/about/index.html',
    '/assets/logo.svg', '/favicon.svg'])
})

it('M3 核验要求远端模式、首页入口和四个入口页同时有效', async () => {
  const root = await tempDir()
  const path = join(root, 'site')
  await buildSite(m3Snapshot, { outDir: path })
  const manifest = await readManifest(join(path, 'build-manifest.json'))
  const entries = ['/daily/index.html', '/featured/index.html', '/clusters/index.html', '/tags/index.html']
  const get = (replace?: (p: string, text: string) => string) => vi.fn(async (input: URL | RequestInfo) => {
    const url = new URL(String(input))
    expect(url.origin).toBe(previewUrl)
    const text = await readFile(join(path, url.pathname === '/' ? 'index.html' : url.pathname), 'utf8')
    return siteResponse(url.pathname, replace ? replace(url.pathname, text) : text)
  })
  const good = await verifyRemoteDeployment(previewUrl, manifest, get())
  expect(good).toMatchObject({ verified: true, modelCallsEnabled: true })
  expect(good.checks.slice(-4).map(check => check.path)).toEqual(entries)

  const invalidPages = await verifyRemoteDeployment(previewUrl, manifest, get((p, text) => entries.includes(p) ? '<h1>全部动态</h1>' : text), 0)
  expect(invalidPages.checks.filter(check => !check.ok).map(check => check.path)).toEqual(entries)
  const wrongModeAndMissingLink = await verifyRemoteDeployment(previewUrl, manifest, get((p, text) => {
    if (p === '/build-manifest.json') return JSON.stringify({ ...manifest, modelCallsEnabled: false })
    if (p === '/') return text.replaceAll('href="tags/"', 'href="missing/"')
    return text
  }), 0)
  expect(wrongModeAndMissingLink.checks.filter(check => !check.ok).map(check => check.path)).toEqual(['/build-manifest.json', '/'])

  const emptyFeed = await verifyRemoteDeployment(previewUrl, manifest, get((p, text) =>
    p === '/feed.xml' ? text.replace(/<item>[\s\S]*<\/item>/, '<item/>') : text), 0)
  expect(emptyFeed.checks.filter(check => !check.ok).map(check => check.path)).toEqual(['/feed.xml'])
  const noFeed = { ...manifest, files: manifest.files.filter(f => f.path !== 'feed.xml'), routes: manifest.routes.filter(r => r !== 'feed.xml'),
    counts: { ...manifest.counts, files: manifest.counts.files - 1 } }
  expect((await verifyRemoteDeployment(previewUrl, noFeed, get(), 0)).verified).toBe(false)
  await writeFile(join(path, 'no-feed.json'), JSON.stringify(noFeed))
  await expect(readManifest(join(path, 'no-feed.json'))).rejects.toThrow('本地构建清单路由无效')

  const wrongBrand = await verifyRemoteDeployment(previewUrl, manifest, get((p, text) => {
    if (p === '/') return text.replace('href="favicon.svg"', 'href="assets/logo.svg"')
    if (p === '/feed.xml') return text.replace('<title>筑 · BuildSignal</title>', '<title>旧品牌</title>')
    return text
  }), 0)
  expect(wrongBrand.checks.filter(check => !check.ok).map(check => check.path)).toEqual(['/', '/feed.xml'])
  const wrongAsset = await verifyRemoteDeployment(previewUrl, manifest, async input => {
    const p = new URL(String(input)).pathname
    if (p === '/favicon.svg') return new Response(await readFile(join(path, 'favicon.svg'), 'utf8'))
    return get((asset, text) => asset === '/assets/logo.svg' ? '<svg/>' : text)(input)
  }, 0)
  expect(wrongAsset.checks.filter(check => !check.ok).map(check => check.path)).toEqual(['/assets/logo.svg', '/favicon.svg'])
  for (const change of [(text: string) => text.replace('</head>', '<base href="/elsewhere/"></head>'),
    (text: string) => text.replace('<img src="assets/logo.svg"', '<img src="assets/logo.svg" srcset="other.svg 1x"'),
    (text: string) => text.replace('lang="en">BuildSignal</span>', 'lang="en">OldSignal</span>')]) {
    const result = await verifyRemoteDeployment(previewUrl, manifest, get((p, text) => p === '/' ? change(text) : text), 0)
    expect(result.checks.filter(check => !check.ok).map(check => check.path)).toEqual(['/'])
  }
})

it.each([false, true])('开启 M3 的刊物按实际清单核验，精选入口存在为 %s', async featured => {
  const root = await tempDir()
  const source = join(root, 'site')
  const path = join(source, 'build-manifest.json')
  await buildSite(snapshot, { outDir: source })
  const original = await readManifest(path)
  const routes = [...original.routes, ...(featured ? ['featured/index.html'] : [])]
  const manifest = { ...original, modelCallsEnabled: true, routes }
  if (!featured) await writeFile(path, JSON.stringify(manifest))
  const requests: string[] = []
  const verified = await verifyRemoteDeployment(previewUrl, featured ? manifest : await readManifest(path), async input => {
    const { pathname } = new URL(String(input))
    requests.push(pathname)
    if (pathname === '/build-manifest.json') return new Response(JSON.stringify(manifest))
    if (pathname === '/featured/index.html') return new Response('<h1>AI 精选</h1>')
    const text = await readFile(join(source, pathname === '/' ? 'index.html' : pathname), 'utf8')
    return siteResponse(pathname, featured && pathname === '/' ? text + '<a href="/featured/">AI 精选</a>' : text)
  })
  expect(verified).toMatchObject({ modelCallsEnabled: true, verified: true })
  expect(requests.filter(p => /^\/(daily|featured|clusters|tags)\//.test(p))).toEqual(featured ? ['/featured/index.html'] : [])
})

it('本地适配器用独立工作目录、锁定的参数与机器输出，错误不带 stderr 或命令行', async () => {
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  vi.stubEnv('DEEPSEEK_API_KEY', 'fixture')
  vi.stubEnv('GOOGLE_API_KEY', 'fixture')
  const root = await tempDir()
  const fake = join(root, 'fixture-cli')
  const argsPath = join(root, 'args.json')
  await writeFile(fake, '#!' + process.execPath + '\n' + [
    "const fs = require('node:fs')",
    'fs.writeFileSync(' + JSON.stringify(argsPath) + ',JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),model:process.env.MODEL_CALLS_ENABLED,disk:process.env.WRANGLER_WRITE_LOGS,modelKeys:!!(process.env.DEEPSEEK_API_KEY||process.env.GOOGLE_API_KEY)}))',
    'fs.writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH,' + JSON.stringify(JSON.stringify({ type: 'pages-deploy',
      pages_project: 'construction-watch', deployment_id: deploymentId, url: previewUrl })) + ')',
  ].join('\n'))
  await chmod(fake, 0o700)
  const adapter = new WranglerPagesDeployer(fake)
  const options = { projectName: 'construction-watch', branch: 'main', outDir: root, commitMessage: '本地模拟' }
  expect(await adapter.deploy(options)).toEqual({ deploymentId, previewUrl })
  const call = JSON.parse(await readFile(argsPath, 'utf8'))
  expect(call.args).toEqual(['pages', 'deploy', root, '--project-name', 'construction-watch', '--branch', 'main',
    '--commit-dirty=true', '--commit-message', '本地模拟'])
  expect(call).toMatchObject({ model: 'false', disk: 'false', modelKeys: false })
  await expect(readdir(call.cwd)).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(fake, '#!/bin/sh\necho "Authorization: Bearer simulated-private-value" >&2\nexit 1\n')
  await expect(adapter.deploy(options)).rejects.toThrow(/^Wrangler 部署进程异常退出$/)
})

it('Wrangler 部署错误做脱敏分类，可重试错误在同一次构建产物上原地重试', async () => {
  expect(classifyWranglerError({ killed: true, signal: 'SIGTERM' })).toMatchObject({ message: 'Wrangler 部署超时', retryable: true })
  expect(classifyWranglerError({ stderr: 'HTTP 403 unauthorized invalid token secret=xyz' })).toMatchObject({ message: 'Wrangler 部署鉴权失败', retryable: false })
  expect(classifyWranglerError({ stderr: '429 Too Many Requests' })).toMatchObject({ message: 'Wrangler 部署触发限流', retryable: true })
  expect(classifyWranglerError({ stderr: 'TypeError: fetch failed ECONNRESET' })).toMatchObject({ message: 'Wrangler 部署网络异常', retryable: true })
  expect(classifyWranglerError({ stderr: '502 Bad Gateway' })).toMatchObject({ message: 'Wrangler 部署接口 5xx', retryable: true })
  expect(classifyWranglerError({ stderr: 'deployment failed, please retry' })).toMatchObject({ message: 'Wrangler 部署失败或部署标识无效', retryable: true })
  expect(classifyWranglerError({ code: 2, stderr: 'unknown error' })).toMatchObject({ message: 'Wrangler 部署进程异常退出', retryable: false })

  const h = await harness()
  const okDeploy = h.services.deployer.deploy.getMockImplementation()!
  h.services.deployer.deploy
    .mockRejectedValueOnce(new PagesDeployError('Wrangler 部署网络异常', true))
    .mockRejectedValueOnce(new PagesDeployError('Wrangler 部署接口 5xx', true))
    .mockImplementationOnce(okDeploy)
  Object.assign(h.services, { deployRetries: 2, deployRetryDelayMs: 0 })
  const receipt = await h.run()
  expect(receipt).toMatchObject({ status: 'success', deploy: { verified: true } })
  expect(h.services.collect).toHaveBeenCalledOnce()
  expect(h.services.build).toHaveBeenCalledOnce()
  expect(h.services.deployer.deploy).toHaveBeenCalledTimes(3)
  const stages = h.services.deployer.deploy.mock.calls.map(([opts]) => opts.outDir)
  expect(new Set(stages).size).toBe(1)

  h.time('2026-12-10T07:00:00')
  h.services.deployer.deploy.mockReset().mockRejectedValue(new PagesDeployError('Wrangler 部署鉴权失败', false))
  const authFailed = await h.run()
  expect(authFailed).toMatchObject({ status: 'failed', error: 'Pages 部署失败', errorReason: 'Wrangler 部署鉴权失败' })
  expect(h.services.deployer.deploy).toHaveBeenCalledOnce()
})

it('采集审计移除 Cookie、会话参数与 MIME 参数中的凭据', async () => {
  const dir = await tempDir()
  const marker = 'simulated-private-value'
  const transport = vi.fn(async () => new Response('正文', { headers: { 'content-type': 'text/html; token=' + marker } }))
  vi.stubGlobal('fetch', transport)
  try {
    const f = createSafeFetcher({ allowedHosts: ['a.gov.cn'] })
    for (const key of ['cookie', 'session_id', 'access_token']) {
      await expect(f.fetchHtml('https://a.gov.cn/a?' + key + '=' + marker)).rejects.toThrow()
    }
    await f.fetchHtml('https://a.gov.cn/a')
    expect(transport).toHaveBeenCalledOnce()
    const path = join(dir, 'audit.json')
    await writeFile(path, JSON.stringify(f.getAuditLog()))
    expect(await readFile(path, 'utf8')).not.toContain(marker)
  } finally { vi.unstubAllGlobals() }
})

it('真实 buildSite + publishIssue 走项目内 var/builds/issue-*/site 成功并清理临时目录', async () => {
  vi.stubEnv('MODEL_CALLS_ENABLED', 'false')
  const projectRoot = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '')
  const outDir = join(projectRoot, '.vitest-publish-out-' + randomUUID())
  const report: Publication = {
    collect: null, build: null,
    deploy: { projectName: 'construction-watch', deploymentId: null, previewUrl: null, verified: false, checks: [] },
  }
  let builtStage = ''
  let deployedDir = ''
  try {
    await publishIssue(
      { projectName: 'construction-watch', branch: 'main', maxPages: 1 },
      report,
      fn => fn(),
      {
        collect: async () => ({ runId: 1, columns: 11, published: 37, quarantined: 0,
          counts: { missing_date: 0, column_failed: 0, date_conflict: 0, unknown_template: 0, parse_error: 0, attachment_rejected: 0 },
          blockedAttachments: 0, fetchFailures: 0, storageFailed: false }),
        build: async dir => {
          builtStage = dir
          await buildSite(snapshot, { outDir: dir })
        },
        verifyPrivacy: async dir => { expect(dir).toBe(builtStage) },
        deployer: { deploy: async options => {
          deployedDir = options.outDir
          return { deploymentId, previewUrl }
        } },
        fetcher: async input => {
          const url = new URL(String(input))
          return siteResponse(url.pathname, await readFile(join(deployedDir, url.pathname === '/' ? 'index.html' : url.pathname), 'utf8'))
        },
      },
      outDir,
    )
    expect(builtStage.startsWith(join(projectRoot, 'var', 'builds', 'issue-'))).toBe(true)
    expect(builtStage.endsWith('/site')).toBe(true)
    expect(deployedDir).toBe(builtStage)
    expect(report.build).toMatchObject({ articles: snapshot.articles.length })
    expect(report.deploy.verified).toBe(true)
    expect(JSON.parse(await readFile(join(outDir, 'build-manifest.json'), 'utf8')).buildId).toBe(report.build!.buildId)
    await expect(access(dirname(builtStage))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
})

it('构建阶段仅记录白名单安全错误原因，未知异常和路径/凭据不写入回执', async () => {
  const h = await harness()
  const bad = structuredClone(m3Snapshot)
  bad.articles.find(article => article.ai)!.ai!.importanceScore = 101
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  h.services.build.mockImplementationOnce(async dir => { await buildSite(bad, { outDir: dir }) })
  const known = await h.run({ force: true })
  expect(known).toMatchObject({ status: 'failed', error: '构建失败', errorReason: '文章 AI 字段无效' })

  const secret = 'token=simulated-private-value /Users/example/private'
  h.services.build.mockRejectedValueOnce(new Error(secret))
  const unknown = await h.run({ force: true })
  expect(unknown).toMatchObject({ status: 'failed', error: '构建失败' })
  expect(unknown).not.toHaveProperty('errorReason')
  const raw = await readFile(join(h.receiptsDir, unknown.receiptId + '.json'), 'utf8')
  expect(raw).not.toContain('simulated-private-value')
  expect(raw).not.toContain('/Users/example/')
})

it('远端校验核对 search-data.js、子频道 RSS 清单存在性及脱敏网络错误分类', async () => {
  const h = await harness()
  await h.run()
  const manifest = await readManifest(join(h.outDir, 'build-manifest.json'))
  const badSearch = await verifyRemoteDeployment(previewUrl, manifest, async input => {
    const pathname = new URL(String(input)).pathname
    if (pathname === '/assets/search-data.js') return siteResponse(pathname, 'window.__bsSearchLoad({"v":1,"r":[[1,"标题"]]})\n')
    return siteResponse(pathname, await readFile(join(h.outDir, pathname === '/' ? 'index.html' : pathname), 'utf8'))
  }, 0)
  expect(badSearch.verified).toBe(false)
  expect(badSearch.checks.find(c => c.path === '/assets/search-data.js')?.ok).toBe(false)

  const searchDataRaw = await readFile(join(h.outDir, 'assets/search-data.js'), 'utf8')
  const validPayload = JSON.parse(/^window\.__bsSearchLoad\((\{[^\n]*\})\)\s*$/.exec(searchDataRaw)![1])
  for (const mutate of [
    (d: typeof validPayload) => { d.s = [null] },
    (d: typeof validPayload) => { d.p = [{}] },
    (d: typeof validPayload) => { d.r[0][13] = {} },
    (d: typeof validPayload) => {
      const row = d.r[0]
      while (row.length < 16) row.push(row.length === 13 ? '' : -1)
      row[16] = [999]
    },
  ]) {
    const mutated = structuredClone(validPayload)
    mutate(mutated)
    const body = `window.__bsSearchLoad(${JSON.stringify(mutated)})\n`
    const tamperedManifest = {
      ...manifest,
      files: manifest.files.map(f => f.path === 'assets/search-data.js'
        ? { ...f, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') } : f),
    }
    const res = await verifyRemoteDeployment(previewUrl, tamperedManifest, async input => {
      const pathname = new URL(String(input)).pathname
      if (pathname === '/assets/search-data.js') return siteResponse(pathname, body)
      return siteResponse(pathname, await readFile(join(h.outDir, pathname === '/' ? 'index.html' : pathname), 'utf8'))
    }, 0)
    expect(res.verified).toBe(false)
    expect(res.checks.find(c => c.path === '/assets/search-data.js')?.ok).toBe(false)
  }

  const plainAsset = await verifyRemoteDeployment(previewUrl, manifest, async input => {
    const pathname = new URL(String(input)).pathname
    if (pathname === '/assets/search.js' || pathname === '/assets/style.css') {
      return new Response(await readFile(join(h.outDir, pathname), 'utf8'), { headers: { 'content-type': 'text/plain' } })
    }
    return siteResponse(pathname, await readFile(join(h.outDir, pathname === '/' ? 'index.html' : pathname), 'utf8'))
  }, 0)
  expect(plainAsset.verified).toBe(false)
  expect(plainAsset.checks.filter(c => !c.ok).map(c => c.path)).toEqual(['/assets/search.js', '/assets/style.css'])

  const foldedDir = await tempDir()
  const foldedSnapshot = structuredClone(snapshot)
  const baseBody = ['这是同一份正式政策文件正文，包含完整管理要求与执行细则。'.repeat(4)]
  const lead = { ...foldedSnapshot.articles[0], title: '关于加强工程质量管理工作的通知', bodyStatus: 'ok' as const, bodyParagraphs: baseBody, excerptParagraphs: baseBody }
  const copy = { ...lead, id: foldedSnapshot.articles[19].id - 1, publishedAt: foldedSnapshot.articles[19].publishedAt, originalUrl: lead.originalUrl + '?copy=1' }
  foldedSnapshot.articles = [
    lead,
    ...foldedSnapshot.articles.slice(1, 20),
    copy,
  ].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id)
  foldedSnapshot.sources = foldedSnapshot.sources.map(s => ({
    ...s,
    columns: s.columns.map(c => ({
      ...c,
      articleCount: foldedSnapshot.articles.filter(a => a.sourceId === s.sourceId && a.columnId === c.columnId).length,
    })),
  }))
  await buildSite(foldedSnapshot, { outDir: foldedDir, pageSize: 20 })
  const foldedManifest = await readManifest(join(foldedDir, 'build-manifest.json'))
  expect(foldedManifest.counts.articles).toBe(21)
  expect(foldedManifest.routes).not.toContain('page/2/index.html')
  const foldedVerify = await verifyRemoteDeployment(previewUrl, foldedManifest, async input => {
    const pathname = new URL(String(input)).pathname
    return siteResponse(pathname, await readFile(join(foldedDir, pathname === '/' ? 'index.html' : pathname), 'utf8'))
  }, 0)
  expect(foldedVerify.verified).toBe(true)

  const netErr = await verifyRemoteDeployment(previewUrl, manifest, async input => {
    const pathname = new URL(String(input)).pathname
    if (pathname === '/assets/style.css') {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('reset https://secret.example'), { code: 'ECONNRESET' }) })
    }
    return siteResponse(pathname, await readFile(join(h.outDir, pathname === '/' ? 'index.html' : pathname), 'utf8'))
  }, 0)
  const cssCheck = netErr.checks.find(c => c.path === '/assets/style.css')!
  expect(cssCheck.ok).toBe(false)
  expect(cssCheck.error).toContain('ECONNRESET')
  expect(cssCheck.error).not.toContain('secret.example')

  const dir = await tempDir()
  await buildSite(m3Snapshot, { outDir: dir })
  const m3Manifest = await readManifest(join(dir, 'build-manifest.json'))
  expect(m3Manifest.files.map(f => f.path)).toEqual(expect.arrayContaining(['featured/feed.xml', 'daily/feed.xml']))
  const feedChecked = await verifyRemoteDeployment(previewUrl, m3Manifest, async input => {
    const pathname = new URL(String(input)).pathname
    return siteResponse(pathname, await readFile(join(dir, pathname === '/' ? 'index.html' : pathname), 'utf8'))
  }, 0)
  expect(feedChecked.verified).toBe(true)
  expect(feedChecked.checks.map(c => c.path)).toEqual(expect.arrayContaining(['/featured/feed.xml', '/daily/feed.xml']))
})

it('publishIssue 区分单篇 AI 软错与系统性故障、透传 LostLockError、放行新 8 条安全原因并清理 Wrangler 敏感环境变量', async () => {
  vi.stubEnv('MODEL_CALLS_ENABLED', 'true')
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-fixture')
  vi.stubEnv('PRIVACY_PRIVATE_VALUES', 'private-fixture')
  const h = await harness()
  h.services.runAiPipeline.mockResolvedValueOnce({
    ...aiSuccess, decided: 12, enriched: 3, calls: 15,
    errors: { 'enrich/attachment_transient': 1, 'decide/invalid_decision': 1 },
  } as never)
  const softReceipt = await h.run()
  expect(softReceipt.ai).toEqual({
    degraded: false, failed: false, budgetExhausted: false, decided: 12, enriched: 3, calls: 15,
    errors: { 'enrich/attachment_transient': 1, 'decide/invalid_decision': 1 },
  })

  h.time('2026-12-10T07:00:00')
  h.services.runAiPipeline.mockResolvedValueOnce({
    ...aiSuccess, decided: 5, enriched: 1, calls: 6, errors: { 'decide/http_403': 1 },
  } as never)
  const authReceipt = await h.run()
  expect(authReceipt.ai).toMatchObject({ degraded: true, failed: true, errors: { 'decide/http_403': 1 } })

  h.time('2026-12-10T12:00:00')
  h.services.runAiPipeline.mockResolvedValueOnce({
    ...aiSuccess, decided: 1, enriched: 0, calls: 6, errors: { 'enrich/http_503': 5 },
  } as never)
  const enrichFailReceipt = await h.run()
  expect(enrichFailReceipt.ai).toMatchObject({ degraded: true, failed: true, decided: 1, enriched: 0 })

  h.time('2026-12-10T20:00:00')
  h.services.build.mockRejectedValueOnce(new Error('站点地图超出规范上限'))
  const safeReasonReceipt = await h.run()
  expect(safeReasonReceipt).toMatchObject({ status: 'failed', error: '构建失败', errorReason: '站点地图超出规范上限' })

  const hardRepair = { ...(softReceipt.collect!.repair as object), systemic: false, blockedColumns: [{ source: 'official-mohurd' as const, column: 'policy', reason: 'tls' }] }
  const hardSingleCol = { ...softReceipt.collect!, columns: 1, repair: hardRepair as never }
  expect(blocksCollection(hardSingleCol)).toBe(false)
  expect(shouldStopRepair(hardSingleCol)).toBe(true)
  expect(shouldStopRepair({ ...hardSingleCol, repair: { ...hardRepair, blockedColumns: [] } as never })).toBe(false)
  expect(blocksCollection({ ...softReceipt.collect!, columns: 1, repair: { ...softReceipt.collect!.repair!, systemic: true } as never })).toBe(false)

  await expect(publishIssue(
    { projectName: 'construction-watch', branch: 'main', maxPages: 1 },
    { collect: null, build: null, deploy: { projectName: 'construction-watch', deploymentId: null, previewUrl: null, verified: false, checks: [] } },
    () => { throw new LostLockError('lost') },
    { collect: h.services.collect },
    join(h.root, 'lost-out'),
  )).rejects.toBeInstanceOf(LostLockError)

  const root = await tempDir()
  const fake = join(root, 'fake-wrangler')
  const envOut = join(root, 'env.json')
  await writeFile(fake, '#!' + process.execPath + '\n' + [
    "const fs = require('node:fs')",
    'fs.writeFileSync(' + JSON.stringify(envOut) + ', JSON.stringify({ anth: Boolean(process.env.ANTHROPIC_API_KEY), priv: Boolean(process.env.PRIVACY_PRIVATE_VALUES) }))',
    'fs.writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, ' + JSON.stringify(JSON.stringify({
      type: 'pages-deploy', pages_project: 'construction-watch', deployment_id: deploymentId, url: previewUrl,
    })) + ')',
  ].join('\n'))
  await chmod(fake, 0o700)
  await new WranglerPagesDeployer(fake).deploy({ projectName: 'construction-watch', branch: 'main', outDir: root })
  expect(JSON.parse(await readFile(envOut, 'utf8'))).toEqual({ anth: false, priv: false })
})
