export const defaultSiteBaseUrl = 'https://buildsignal.capx-ai.com'

export function isModelCallsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MODEL_CALLS_ENABLED === undefined || env.MODEL_CALLS_ENABLED === 'false') return false
  if (env.MODEL_CALLS_ENABLED === 'true') return true
  throw new Error('MODEL_CALLS_ENABLED 仅支持 true 或 false')
}

export function assertZeroLlmMode(): false {
  if ((process.env.MODEL_CALLS_ENABLED ?? 'false') !== 'false') {
    throw new Error('M1 要求 MODEL_CALLS_ENABLED=false')
  }
  return false
}

export function readConfig() {
  return {
    modelCallsEnabled: isModelCallsEnabled(),
    databaseUrl: process.env.DATABASE_URL ?? 'postgres://localhost:5432/construction_watch',
    siteBaseUrl: process.env.SITE_BASE_URL ?? defaultSiteBaseUrl,
  }
}
