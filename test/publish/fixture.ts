import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import type { SiteDataSnapshot } from '../../src/contracts/index.js'
import type { Services } from '../../src/publish/pipeline.js'
import type { PagesOptions } from '../../src/publish/pages.js'
import { buildSite } from '../../src/site/build.js'
import { tick } from '../../src/scheduler/tick.js'
import { isModelCallsEnabled } from '../../src/shared/config.js'

const classified: SiteDataSnapshot = JSON.parse(await readFile(new URL('../fixtures/sample-site-snapshot.json', import.meta.url), 'utf8'))
export const snapshot: SiteDataSnapshot = { ...classified, modelCallsEnabled: false,
  articles: classified.articles.map(({ decision, ai, ...article }) => article) }
const first = classified.articles.find(article => article.decision?.docStage === '征求意见')!
const second = classified.articles.find(article => article.decision?.tier === 'L1' && article.sourceId !== first.sourceId)!
const articleIds = [first.id, second.id]
export const m3Snapshot: SiteDataSnapshot = {
  ...classified,
  clusters: [{ id: 1, title: '示例归组', summary: '公开事件摘要', tags: ['质量安全'], importanceScore: 82,
    sourceCount: 2, articleCount: 2, latestPublishedAt: first.publishedAt,
    members: articleIds.map(articleId => ({ articleId, role: '来源' })) }],
  dailyBriefs: [{ briefDate: first.publishedAt, headline: '示例日报', overview: '公开内容导读',
    topPicks: [{ title: '示例动态', summary: '公开动态摘要', articleIds, clusterIds: [1] }], sections: [], sourceArticleIds: articleIds }],
}
export const aiSuccess = {
  modelCallsEnabled: true, skipped: false, dryRun: false, date: first.publishedAt, enriched: 2, unchanged: 0,
  models: {}, calls: 3, budgetExhausted: false, dailyLimitReached: false, articleLimitReached: false,
  cluster: { skipped: false, groups: 1 }, brief: { skipped: false, reason: 'generated' }, errors: {},
} as const
export const deploymentId = 'da7efeed-0000-4888-9999-123456789abc'
export const previewUrl = 'https://da7efeed.construction-watch.pages.dev'
export function siteResponse(path: string, body: string) {
  if (path.endsWith('.svg')) return new Response(body, { headers: { 'content-type': 'image/svg+xml' } })
  if (path.endsWith('.js')) return new Response(body, { headers: { 'content-type': 'application/javascript; charset=utf-8' } })
  if (path.endsWith('.css')) return new Response(body, { headers: { 'content-type': 'text/css; charset=utf-8' } })
  return new Response(body)
}

export async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'construction-m2-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

export async function harness() {
  const root = await tempDir()
  const outDir = join(root, 'dist-site')
  const statePath = join(root, 'var/scheduler/state.json')
  const receiptsDir = join(root, 'var/receipts')
  let now = new Date('2026-12-09T20:00:00+08:00')
  let serving = ''
  const services = {
    collect: vi.fn<NonNullable<Services['collect']>>(async (_maxPages: number) => ({ runId: 1, columns: 11, published: 37, quarantined: 0,
      counts: { missing_date: 0, column_failed: 0, date_conflict: 0, unknown_template: 0, parse_error: 0, attachment_rejected: 0 },
      blockedAttachments: 0, fetchFailures: 0, storageFailed: false })),
    runAiPipeline: vi.fn<NonNullable<Services['runAiPipeline']>>(async () => aiSuccess),
    build: vi.fn(async (dir: string) => { await buildSite(isModelCallsEnabled() ? m3Snapshot : snapshot, { outDir: dir }) }),
    verifyPrivacy: vi.fn(async (_dir: string) => {}),
    deployer: { deploy: vi.fn(async (options: PagesOptions) => {
      serving = options.outDir
      return { deploymentId, previewUrl }
    }) },
    fetcher: vi.fn(async (input: URL | RequestInfo, _init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.origin !== previewUrl) throw new Error('意外出站')
      return siteResponse(url.pathname, await readFile(join(serving, url.pathname === '/' ? 'index.html' : url.pathname), 'utf8'))
    }), verifyRetryDelayMs: 0,
  }
  const options = { outDir, statePath, receiptsDir, projectName: 'construction-watch', branch: 'main', maxPages: 1, clock: () => now }
  return { root, outDir, statePath, receiptsDir, services, options,
    time: (s: string) => { now = new Date(s + '+08:00') },
    run: (extra: Partial<Parameters<typeof tick>[0]> = {}) => tick({ ...options, ...extra }, services),
    state: async () => JSON.parse(await readFile(statePath, 'utf8')),
    manifest: async () => readFile(join(outDir, 'build-manifest.json'), 'utf8'),
  }
}
