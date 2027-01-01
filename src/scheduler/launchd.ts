import { existsSync } from 'node:fs'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { limit } from '../ai/types.js'
import { defaultSiteBaseUrl, isModelCallsEnabled } from '../shared/config.js'
import { references } from './credentials.js'
import { hours } from './slots.js'

export const label = 'com.capx.construction-watch.publisher'
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '')
const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const string = (s: string) => '<string>' + xml(s) + '</string>'
const launchdModelCallsEnabled = () => isModelCallsEnabled({ MODEL_CALLS_ENABLED: process.env.MODEL_CALLS_ENABLED ?? 'true' })

export async function renderLaunchd(outputDir = process.env.LAUNCHD_OUTPUT_DIR || join(root, 'var/launchd')) {
  const workDir = process.env.LAUNCHD_WORK_DIR ? resolve(process.env.LAUNCHD_WORK_DIR) : root
  const modelCallsEnabled = launchdModelCallsEnabled()
  const brewNode = '/opt/homebrew/bin/node'
  const node = process.env.LAUNCHD_NODE_PATH ? resolve(process.env.LAUNCHD_NODE_PATH) : existsSync(brewNode) ? brewNode : process.execPath
  const refs = references(modelCallsEnabled)
  const tsxCandidate = join(workDir, 'node_modules/.bin/tsx')
  const tsx = existsSync(tsxCandidate) ? await realpath(tsxCandidate) : await realpath(join(root, 'node_modules/.bin/tsx'))
  const args = [node, tsx, join(workDir, 'src/cli/scheduler-tick.ts')]
  // 模板只引用本机无密码数据库。不得把调用方的环境、代理或连接串整个写入 plist。
  const pathDirs = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
  const logs = resolve(process.env.LAUNCHD_LOG_DIR || join(homedir(), 'Library/Logs/construction-watch'))
  const env = { PATH: [...new Set([...pathDirs, dirname(node)])].join(':'),
    PUBLISH_CREDENTIALS: '1password', ...refs,
    NODE_REDIRECT_WARNINGS: join(logs, 'publisher.warnings.log'),
    WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_SANITIZE: 'true', WRANGLER_LOG: 'error',
    TZ: 'Asia/Shanghai', MODEL_CALLS_ENABLED: String(modelCallsEnabled), DATABASE_URL: 'postgres://localhost:5432/construction_watch',
    SITE_BASE_URL: defaultSiteBaseUrl, CF_PAGES_PROJECT_NAME: 'construction-watch', CF_PAGES_BRANCH: 'main',
    COLLECT_MAX_PAGES: '1',
    ...(modelCallsEnabled && { DECISION_PRIMARY: 'gemini', WRITING_PROVIDERS: 'gemini',
      ...(process.env.LLM_DAILY_MAX_CALLS !== undefined && {
        LLM_DAILY_MAX_CALLS: String(limit(process.env.LLM_DAILY_MAX_CALLS, Infinity)) }),
      LLM_RUN_MAX_ARTICLES: String(limit(process.env.LLM_RUN_MAX_ARTICLES, 80)),
      LLM_RUN_MAX_DECISIONS: String(limit(process.env.LLM_RUN_MAX_DECISIONS, 200)) }),
    ...(process.env.SCHEDULER_STATE_PATH && { SCHEDULER_STATE_PATH: resolve(process.env.SCHEDULER_STATE_PATH) }),
  }
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>Label</key>' + string(label),
    '<key>ProgramArguments</key><array>' + args.map(string).join('') + '</array>',
    '<key>WorkingDirectory</key>' + string(workDir),
    '<key>EnvironmentVariables</key><dict>',
    ...Object.entries(env).map(([k,v]) => '<key>' + k + '</key>' + string(v)), '</dict>',
    '<key>StartCalendarInterval</key><array>',
    ...hours.map(h => '<dict><key>Hour</key><integer>' + h + '</integer><key>Minute</key><integer>0</integer></dict>'), '</array>',
    '<key>StartInterval</key><integer>300</integer>', '<key>RunAtLoad</key><true/>',
    '<key>StandardOutPath</key>' + string(join(logs, 'publisher.out.log')),
    '<key>StandardErrorPath</key>' + string(join(logs, 'publisher.err.log')), '</dict></plist>', '',
  ].join('\n')
  await mkdir(outputDir, { recursive: true })
  const path = join(outputDir, label + '.plist')
  await writeFile(path, plist, { mode: 0o600 })
  return path
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  renderLaunchd().then(path => console.log(JSON.stringify({ modelCallsEnabled: launchdModelCallsEnabled(), path }))).catch(() => {
    console.error(JSON.stringify({ modelCallsEnabled: false, error: '模板生成失败' }))
    process.exitCode = 1
  })
}
