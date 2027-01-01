import { spawnSync } from 'node:child_process'
import { constants, existsSync, realpathSync } from 'node:fs'
import { access, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { renderLaunchd, label } from '../../src/scheduler/launchd.js'
import { buildSite } from '../../src/site/build.js'
import { m3Snapshot, snapshot, tempDir } from '../publish/fixture.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
function cli(dir: string, file: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'),
    join(root, 'src/cli', file + '.ts'), ...args], { cwd: dir, encoding: 'utf8',
    env: { ...process.env, MODEL_CALLS_ENABLED: 'false', NODE_NO_WARNINGS: '1', ...env } })
}

it('生产 launchd 模板开启 M3，交给调度器按需注入 1Password 凭据', async () => {
  const dir = await tempDir()
  vi.stubEnv('MODEL_CALLS_ENABLED', undefined)
  vi.stubEnv('PUBLISH_CREDENTIALS', undefined)
  vi.stubEnv('LLM_DAILY_MAX_CALLS', undefined)
  vi.stubEnv('LLM_RUN_MAX_ARTICLES', undefined)
  vi.stubEnv('LAUNCHD_NODE_PATH', undefined)
  vi.stubEnv('LAUNCHD_LOG_DIR', undefined)
  vi.stubEnv('CLOUDFLARE_OP_ENTRY', 'test <entry> & lookup')
  vi.stubEnv('GOOGLE_OP_ENTRY', undefined)
  vi.stubEnv('DATABASE_URL', 'postgres://user:secret-value@localhost/db?token=secret-value')
  vi.stubEnv('CLOUDFLARE_API_TOKEN', 'secret-value')
  vi.stubEnv('DEEPSEEK_API_KEY', 'secret-value')
  vi.stubEnv('GOOGLE_API_KEY', 'secret-value')
  let path
  try { path = await renderLaunchd(dir) } finally { vi.unstubAllEnvs() }
  expect(path).toBe(join(dir, label + '.plist'))
  expect(spawnSync('plutil', ['-lint', path]).status).toBe(0)
  const xml = await readFile(path, 'utf8')
  expect(xml).not.toContain('LLM_DAILY_MAX_CALLS')
  expect(xml).not.toContain('secret-value')
  expect(xml).not.toContain('DEEPSEEK_API_KEY')
  const p = JSON.parse(spawnSync('plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' }).stdout)
  expect(p).toMatchObject({ Label: label, StartInterval: 300, RunAtLoad: true,
    StartCalendarInterval: [7,12,20].map(Hour => ({ Hour, Minute: 0 })),
    WorkingDirectory: root.replace(/\/$/, ''), EnvironmentVariables: { TZ: 'Asia/Shanghai', MODEL_CALLS_ENABLED: 'true',
      DECISION_PRIMARY: 'gemini', WRITING_PROVIDERS: 'gemini', LLM_RUN_MAX_ARTICLES: '80',
      LLM_RUN_MAX_DECISIONS: '200',
      SITE_BASE_URL: 'https://buildsignal.capx-ai.com', CF_PAGES_PROJECT_NAME: 'construction-watch', COLLECT_MAX_PAGES: '1' } })
  const node = existsSync('/opt/homebrew/bin/node') ? '/opt/homebrew/bin/node' : process.execPath
  const expectedTsx = realpathSync(join(root, 'node_modules/.bin/tsx'))
  expect(p.ProgramArguments).toEqual([node, expectedTsx, join(root, 'src/cli/scheduler-tick.ts')])
  expect(p.EnvironmentVariables).toMatchObject({ PUBLISH_CREDENTIALS: '1password', CLOUDFLARE_OP_ENTRY: 'test <entry> & lookup',
    GOOGLE_OP_ENTRY: '[API] Google - Gemini' })
  for (const path of [p.ProgramArguments[0], node]) {
    expect(isAbsolute(path)).toBe(true)
    await access(path, constants.X_OK)
  }
  expect(p.EnvironmentVariables).toMatchObject({ WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false',
    WRANGLER_LOG_SANITIZE: 'true', WRANGLER_LOG: 'error',
    PATH: expect.stringContaining('/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin') })
  expect(p.EnvironmentVariables).not.toHaveProperty('CLOUDFLARE_API_TOKEN')
  expect(p.StandardOutPath).toMatch(/\/Library\/Logs\/construction-watch\/publisher\.out\.log$/)
  expect(p.StandardErrorPath).toMatch(/\/Library\/Logs\/construction-watch\/publisher\.err\.log$/)
  expect(p.EnvironmentVariables.NODE_REDIRECT_WARNINGS).toBe(join(dirname(p.StandardErrorPath), 'publisher.warnings.log'))
})

it('launchd 允许覆盖路径和预算，关闭 M3 时仅注入发布条目', async () => {
  const dir = await tempDir()
  const output = join(dir, 'templates')
  const logs = join(dir, 'log files')
  const state = join(dir, 'alternate-state.json')
  vi.stubEnv('LAUNCHD_OUTPUT_DIR', output)
  vi.stubEnv('LAUNCHD_LOG_DIR', logs)
  vi.stubEnv('LAUNCHD_NODE_PATH', process.execPath)
  vi.stubEnv('SCHEDULER_STATE_PATH', state)
  vi.stubEnv('CLOUDFLARE_OP_ENTRY', 'fixture reference')
  vi.stubEnv('GOOGLE_OP_ENTRY', 'fixture reference')
  vi.stubEnv('LLM_DAILY_MAX_CALLS', '100')
  vi.stubEnv('LLM_RUN_MAX_ARTICLES', '40')
  vi.stubEnv('LLM_RUN_MAX_DECISIONS', '120')
  const customWorkDir = join(dir, 'release-worktree')
  vi.stubEnv('LAUNCHD_WORK_DIR', customWorkDir)
  try {
    for (const mode of ['true', 'false']) {
      vi.stubEnv('MODEL_CALLS_ENABLED', mode)
      const path = await renderLaunchd()
      expect(path).toBe(join(output, label + '.plist'))
      const p = JSON.parse(spawnSync('plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' }).stdout)
      expect(p).toMatchObject({ WorkingDirectory: customWorkDir,
        StandardOutPath: join(logs, 'publisher.out.log'), StandardErrorPath: join(logs, 'publisher.err.log'),
        EnvironmentVariables: { MODEL_CALLS_ENABLED: mode, SCHEDULER_STATE_PATH: state } })
      expect(p.ProgramArguments[0]).toBe(process.execPath)
      expect(p.ProgramArguments.at(-1)).toBe(join(customWorkDir, 'src/cli/scheduler-tick.ts'))
      if (mode === 'true') {
        expect(p.EnvironmentVariables).toMatchObject({ LLM_DAILY_MAX_CALLS: '100', LLM_RUN_MAX_ARTICLES: '40', LLM_RUN_MAX_DECISIONS: '120' })
        expect(p.EnvironmentVariables.GOOGLE_OP_ENTRY).toBe('fixture reference')
        expect(p.ProgramArguments.some((arg: string) => arg.startsWith('DEEPSEEK_API_KEY='))).toBe(false)
      } else {
        expect(p.EnvironmentVariables).not.toHaveProperty('GOOGLE_OP_ENTRY')
        expect(p.EnvironmentVariables).not.toHaveProperty('LLM_DAILY_MAX_CALLS')
        expect(p.EnvironmentVariables).not.toHaveProperty('LLM_RUN_MAX_ARTICLES')
        expect(p.EnvironmentVariables).not.toHaveProperty('LLM_RUN_MAX_DECISIONS')
      }
    }
  } finally { vi.unstubAllEnvs() }
})

it.each(['publish-once', 'scheduler-tick'])('%s 的 M3 dry-run 无网络、数据库或状态推进，支持指定状态路径', async file => {
  const dir = await tempDir()
  const path = join(dir, 'isolated/state.json')
  const args = ['--now', '2026-12-10T07:00:00+08:00', '--dry-run', '--max-pages', '1', '--skip-enrich']
  const r = cli(dir, file, [...args, ...(file === 'publish-once' ? [] : ['--state-path', path])],
    { MODEL_CALLS_ENABLED: 'true', DATABASE_URL: 'invalid', SCHEDULER_STATE_PATH: path })
  expect(r.status, r.stderr).toBe(0)
  expect(JSON.parse(r.stdout)).toMatchObject({ status: 'dry_run', slotKey: '2026-12-10@07:00', modelCallsEnabled: true,
    ai: null, triggerReason: file === 'publish-once' ? 'manual' : 'scheduled', deploy: { verified: false } })
  await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('CLI 可离线复用 M2 首刊并拒绝无效的模型开关', async () => {
  const dir = await tempDir()
  const args = ['--now', '2026-12-10T07:00:00+08:00', '--dry-run', '--max-pages', '1']
  const digest = await buildSite(snapshot, { outDir: join(dir, 'dist-site') })
  const reused = cli(dir, 'publish-once', [...args, '--skip-collect', '--skip-build'])
  expect(JSON.parse(reused.stdout)).toMatchObject({ status: 'dry_run', build: { buildId: digest.buildId }, collect: null })
  const bad = cli(dir, 'scheduler-tick', args, { MODEL_CALLS_ENABLED: 'invalid' })
  expect(bad.status).toBe(1)
  expect(JSON.parse(bad.stderr)).toMatchObject({ modelCallsEnabled: false, error: 'MODEL_CALLS_ENABLED 仅支持 true 或 false' })
})

it.each([snapshot, m3Snapshot])('独立远端核验 CLI 以本地清单 $modelCallsEnabled 模式核验离线模拟站', async fixture => {
  const dir = await tempDir()
  await buildSite(fixture, { outDir: join(dir, 'dist-site') })
  const preload = join(dir, 'fixture-fetch.mjs')
  await writeFile(preload, [
    "import { readFile } from 'node:fs/promises'",
    "globalThis.fetch = async input => { const url = new URL(String(input)); if (url.origin !== 'https://sample.pages.dev') throw Error();",
    "if (process.env.TEST_FAIL && url.pathname === '/feed.xml') return new Response(null, {status:500});",
    "const text = await readFile('dist-site' + (url.pathname === '/' ? '/index.html' : url.pathname), 'utf8');",
    "return new Response(text, url.pathname.endsWith('.svg') ? {headers:{'content-type':'image/svg+xml'}} : url.pathname.endsWith('.js') ? {headers:{'content-type':'application/javascript'}} : url.pathname.endsWith('.css') ? {headers:{'content-type':'text/css'}} : undefined) }",
  ].join('\n'))
  for (const fail of ['', 'yes']) {
    const r = cli(dir, 'verify-remote', ['--url', 'https://sample.pages.dev', '--manifest', 'dist-site/build-manifest.json'],
      { TEST_FAIL: fail, NODE_OPTIONS: '--import=' + preload, MODEL_CALLS_ENABLED: String(!fixture.modelCallsEnabled) })
    expect(r.status, r.stderr).toBe(fail ? 1 : 0)
    expect(JSON.parse(r.stdout)).toMatchObject({ modelCallsEnabled: fixture.modelCallsEnabled, verified: !fail, checks: expect.any(Array) })
  }
}, 20_000)

it('scheduler-tick 跳过态默认静默，传 --verbose 才输出 JSON', async () => {
  const dir = await tempDir()
  const statePath = join(dir, 'state.json')
  await writeFile(statePath, JSON.stringify({ lastSuccessSlotKey: '2026-12-10@07:00' }))
  const quiet = cli(dir, 'scheduler-tick', ['--now', '2026-12-10T07:05:00+08:00', '--manual', '--state-path', statePath])
  expect(quiet.status, quiet.stderr).toBe(0)
  expect(quiet.stdout.trim()).toBe('')

  const verbose = cli(dir, 'scheduler-tick', ['--now', '2026-12-10T07:05:00+08:00', '--manual', '--verbose', '--state-path', statePath])
  expect(verbose.status, verbose.stderr).toBe(0)
  expect(JSON.parse(verbose.stdout)).toMatchObject({ status: 'skipped_already_published' })
})
