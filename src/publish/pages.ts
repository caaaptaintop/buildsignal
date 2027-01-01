import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export interface Deployment { deploymentId: string; previewUrl: string }
export interface PagesOptions { outDir: string; projectName: string; branch: string; commitMessage?: string }
export interface PagesDeployer { deploy(options: PagesOptions): Promise<Deployment> }

export class PagesDeployError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message) }
}

export function classifyWranglerError(error: unknown): PagesDeployError {
  if (error instanceof PagesDeployError) return error
  const e = error as { killed?: boolean; signal?: string | null; code?: number | string | null; stderr?: unknown; stdout?: unknown } | null
  if (e?.killed === true || e?.signal === 'SIGTERM' || e?.code === 'ETIMEDOUT') {
    return new PagesDeployError('Wrangler 部署超时', true)
  }
  const output = [e?.stderr, e?.stdout].filter((v): v is string => typeof v === 'string').join('\n')
  if (/authentication|invalid.*token|unauthorized|permission denied|\b40[13]\b/i.test(output)) {
    return new PagesDeployError('Wrangler 部署鉴权失败', false)
  }
  if (/rate.?limit|too many requests|\b429\b/i.test(output)) {
    return new PagesDeployError('Wrangler 部署触发限流', true)
  }
  if (/econnreset|econnrefused|etimedout|enotfound|eai_again|fetch failed|network|socket|ehostunreach|enetunreach/i.test(output)) {
    return new PagesDeployError('Wrangler 部署网络异常', true)
  }
  if (/\b50[0234]\b|internal server error|bad gateway|service unavailable|gateway timeout/i.test(output)) {
    return new PagesDeployError('Wrangler 部署接口 5xx', true)
  }
  if (/部署失败|deployment failed|deployment failure|temporar(?:y|ily)|try again|please retry|transient|service busy/i.test(output)) {
    return new PagesDeployError('Wrangler 部署失败或部署标识无效', true)
  }
  if (typeof e?.code === 'number' && e.code !== 0) {
    return new PagesDeployError('Wrangler 部署进程异常退出', false)
  }
  return new PagesDeployError('Wrangler 部署失败或部署标识无效', false)
}

export function validProject(name: string) {
  return /^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/.test(name)
}

export function checkedDeployment(id: unknown, previewUrl: unknown, projectName: string): Deployment {
  if (typeof id !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)
    || typeof previewUrl !== 'string' || !validProject(projectName)) throw new Error('Pages 部署标识无效')
  const url = new URL(previewUrl)
  const [prefix, site] = url.hostname.split('.')
  if (!/^[a-f\d]{8,32}$/i.test(prefix) || !validProject(site)
    || (site !== projectName && !site.startsWith(projectName + '-'))
    || url.href !== 'https://' + prefix + '.' + site + '.pages.dev/') throw new Error('Pages 预览地址无效')
  return { deploymentId: id, previewUrl: url.origin }
}

export class WranglerPagesDeployer implements PagesDeployer {
  constructor(private readonly executable = fileURLToPath(new URL('../../node_modules/.bin/wrangler', import.meta.url))) {}

  async deploy({ outDir, projectName, branch, commitMessage }: PagesOptions): Promise<Deployment> {
    if (!validProject(projectName) || !branch || branch.startsWith('-')) throw new Error('Pages 目标无效')
    const args = ['pages', 'deploy', resolve(outDir), '--project-name', projectName, '--branch', branch, '--commit-dirty=true']
    if (commitMessage) args.push('--commit-message', commitMessage)
    const cwd = await mkdtemp(join(tmpdir(), 'construction-pages-'))
    const output = join(cwd, 'deployment.jsonl')
    const env = { ...process.env }
    delete env.RELEASE_AUTHORIZATION
    delete env.OPENAI_API_KEY
    delete env.DATABASE_URL
    delete env.DEEPSEEK_API_KEY
    delete env.GOOGLE_API_KEY
    delete env.ANTHROPIC_API_KEY
    delete env.PRIVACY_PRIVATE_VALUES
    try {
      await promisify(execFile)(this.executable, args, { cwd, timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024, env: {
        ...env, MODEL_CALLS_ENABLED: 'false', CI: '1', WRANGLER_WRITE_LOGS: 'false', WRANGLER_LOG_SANITIZE: 'true',
        WRANGLER_LOG: 'error', WRANGLER_SEND_METRICS: 'false', WRANGLER_OUTPUT_FILE_PATH: output,
      } })
      // 锁定版的机器输出给出完整 deployment_id，终端展示的主机名前缀通常只有 8 位。
      try {
        const entries = (await readFile(output, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        const row = entries.find(e => e.type === 'pages-deploy' && e.pages_project === projectName)
        return checkedDeployment(row?.deployment_id, row?.url, projectName)
      } catch {
        throw new PagesDeployError('Wrangler 部署输出无效', false)
      }
    } catch (error) { throw classifyWranglerError(error) }
    finally { await rm(cwd, { recursive: true, force: true }) }
  }
}
