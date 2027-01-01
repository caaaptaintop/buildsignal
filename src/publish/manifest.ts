import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { domainTags } from '../contracts/index.js'
import { m3Entries, tagSlugs } from '../site/ai.js'
import { brandAssets, ogCard } from '../site/brand.js'
import { sponsorAssets } from '../site/sponsor.js'

export interface Manifest {
  modelCallsEnabled: boolean
  buildId: string
  counts: { articles: number; files: number }
  pageSize: number
  routes: string[]
  files: { path: string; bytes: number; sha256: string }[]
}

const manifestName = 'build-manifest.json'
const allowedTags = new Set<string>(domainTags.map(tag => tagSlugs[tag]))
const basePath = /^(?:(?:sources\/[a-z0-9-]+\/)?(?:page\/[1-9]\d*\/)?index\.html|articles\/[1-9]\d*\/index\.html|(?:sources|about)\/index\.html|search\/(?:page\/[1-9]\d*\/)?index\.html|assets\/(?:(?:search(?:-data)?|site)\.js|style\.css)|feed\.xml|search-index\.json|404\.html|_headers)$/
const m3Path = /^(?:featured\/page\/[1-9]\d*|daily\/\d{4}-\d{2}-\d{2}|clusters\/[1-9]\d*)\/index\.html$/

function allowedFile(path: unknown, modelCallsEnabled: boolean): path is string {
  if (typeof path !== 'string' || path.trim() !== path) return false
  if (basePath.test(path) || brandAssets.has(path) || sponsorAssets.has(path)
    || path === ogCard.path || path === 'robots.txt' || path === 'sitemap.xml') return true
  if (/^daily\/(?:(?:\d{4}-\d{2}-\d{2}\/)?index\.html|feed\.xml)$/.test(path)) return true
  if (!modelCallsEnabled) return false
  if (path === 'featured/feed.xml') return true
  const tag = /^tags\/([a-z0-9-]+)\/(?:page\/[1-9]\d*\/)?index\.html$/.exec(path)
  return Object.hasOwn(m3Entries, path) || m3Path.test(path) || (tag !== null && allowedTags.has(tag[1]))
}

function parseManifest(text: string): Manifest {
  const m = JSON.parse(text)
  if (typeof m?.modelCallsEnabled !== 'boolean' || typeof m.buildId !== 'string'
    || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(m.buildId)
    || !Number.isSafeInteger(m.counts?.articles) || m.counts.articles < 0
    || !Number.isSafeInteger(m.pageSize) || m.pageSize < 1 || !Array.isArray(m.routes)
    || !Array.isArray(m.files) || m.files.length + 1 !== m.counts.files
    || m.routes.filter((p: string) => /^articles\/[1-9]\d*\/index\.html$/.test(p)).length !== m.counts.articles) {
    throw new Error('本地构建清单无效')
  }
  const paths = new Set<string>()
  for (const f of m.files) {
    if (!allowedFile(f?.path, m.modelCallsEnabled) || paths.has(f.path)
      || !Number.isSafeInteger(f.bytes) || f.bytes < 0 || typeof f.sha256 !== 'string' || !/^[a-f\d]{64}$/.test(f.sha256)) {
      throw new Error('清单含非出刊文件或无效校验信息')
    }
    const brandAsset = brandAssets.get(f.path)
    if (brandAsset !== undefined && (f.bytes !== Buffer.byteLength(brandAsset)
      || f.sha256 !== createHash('sha256').update(brandAsset).digest('hex'))) {
      throw new Error('清单品牌资源与内置 SVG 不一致')
    }
    const sponsorAsset = sponsorAssets.get(f.path)
    if (sponsorAsset && (f.bytes !== sponsorAsset.bytes || f.sha256 !== sponsorAsset.sha256)) {
      throw new Error('清单赞助码与已核验 PNG 不一致')
    }
    if (f.path === ogCard.path && (f.bytes !== ogCard.bytes || f.sha256 !== ogCard.sha256)) {
      throw new Error('清单分享图与已核验 PNG 不一致')
    }
    paths.add(f.path)
  }
  const brandAssetCount = [...brandAssets.keys()].filter(path => paths.has(path)).length
  if (brandAssetCount !== 0 && brandAssetCount !== brandAssets.size) throw new Error('清单品牌资源不完整')
  const sponsorAssetCount = [...sponsorAssets.keys()].filter(path => paths.has(path)).length
  if (sponsorAssetCount !== 0 && sponsorAssetCount !== sponsorAssets.size) throw new Error('清单赞助码不完整')
  const routes = new Set(m.routes)
  if (routes.size !== m.routes.length || !routes.has(manifestName) || !routes.has('feed.xml')
    || m.routes.some((path: string) => path !== manifestName && (!paths.has(path) || path.startsWith('assets/')))
    || [...paths].some(path => !path.startsWith('assets/') && !routes.has(path))) {
    throw new Error('本地构建清单路由无效')
  }
  return m
}

export async function readManifest(path: string) {
  return parseManifest(await readFile(path, 'utf8'))
}

export async function stageAcceptedIssue(source: string, stage: string) {
  if (!(await lstat(source)).isDirectory()) throw new Error('刊物目录类型异常')
  const root = await realpath(source)
  async function readIssueFile(relative: string) {
    const path = join(root, relative)
    if (!(await lstat(path)).isFile() || await realpath(path) !== path) throw new Error('清单文件类型异常')
    return readFile(path)
  }
  const text = (await readIssueFile(manifestName)).toString('utf8')
  const manifest = parseManifest(text)
  for (const f of manifest.files) {
    const data = await readIssueFile(f.path)
    if (data.length !== f.bytes || createHash('sha256').update(data).digest('hex') !== f.sha256) {
      throw new Error('首刊文件校验失败')
    }
    const dest = join(stage, f.path)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, data, { flag: 'wx' })
  }
  await writeFile(join(stage, manifestName), text, { flag: 'wx' })
  return manifest
}
