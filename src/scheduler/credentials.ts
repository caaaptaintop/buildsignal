import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CLOUDFLARE_TITLE = '[API] Cloudflare - construction-watch'
const GOOGLE_TITLE = '[API] Google - Gemini'
export function references(models: boolean) {
  return {
    CLOUDFLARE_OP_ENTRY: process.env.CLOUDFLARE_OP_ENTRY || CLOUDFLARE_TITLE,
    ...(models && { GOOGLE_OP_ENTRY: process.env.GOOGLE_OP_ENTRY || GOOGLE_TITLE }),
  }
}

export class CredentialFailure extends Error {
  constructor(readonly reason: 'timeout' | 'keychain_unavailable' | 'op_cli_failed' | 'binding' | 'item' | 'field' | 'helper') {
    super('凭据核验失败')
  }
  get retryable() {
    return this.reason === 'timeout' || this.reason === 'keychain_unavailable' || this.reason === 'op_cli_failed'
  }
}

export function publisherCredentials(models: boolean) {
  const refs = references(models)
  if (refs.CLOUDFLARE_OP_ENTRY !== CLOUDFLARE_TITLE || (models && (refs.GOOGLE_OP_ENTRY !== GOOGLE_TITLE ||
    (process.env.GEMINI_BASE_URL && process.env.GEMINI_BASE_URL.replace(/\/+$/, '') !== 'https://generativelanguage.googleapis.com/v1beta'))))
    throw new CredentialFailure('binding')
  const entries = [['CLOUDFLARE_API_TOKEN', refs.CLOUDFLARE_OP_ENTRY]]
  if (refs.GOOGLE_OP_ENTRY) entries.push(['GOOGLE_API_KEY', refs.GOOGLE_OP_ENTRY])
  const secrets: Record<string, string> = {}
  const helper = join(homedir(), '.local/bin/capx-credential')
  for (const [key, title] of entries) {
    const result = spawnSync(helper, ['publish', 'get', title], {
      env: {}, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'],
    })
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') throw new CredentialFailure('timeout')
    if (result.error || result.signal) throw new CredentialFailure('helper')
    // capx-credential 的 7 合并了 op 调用和 JSON 解码错误，不能据此推断为网络超时。
    if (result.status === 2) throw new CredentialFailure('keychain_unavailable')
    if (result.status === 7) throw new CredentialFailure('op_cli_failed')
    if (result.status === 10) throw new CredentialFailure('item')
    if (result.status === 11) throw new CredentialFailure('field')
    if (result.status !== 0) throw new CredentialFailure('helper')
    if (!result.stdout || /[\s\0]/.test(result.stdout)) throw new CredentialFailure('field')
    secrets[key] = result.stdout
  }
  return secrets
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    publisherCredentials(process.env.MODEL_CALLS_ENABLED !== 'false')
    console.log('1Password 发布凭据已核验，未执行发布')
  } catch {
    console.error('发布凭据核验失败')
    process.exitCode = 1
  }
}
