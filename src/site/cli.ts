import { readFile, realpath } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import type { SiteDataSnapshot } from '../contracts/index.js'
import { createPool } from '../db/pool.js'
import { exportPublicSiteSnapshot } from '../db/snapshot.js'
import { isModelCallsEnabled } from '../shared/config.js'
import { buildSite } from './build.js'

async function main() {
  const enabled = isModelCallsEnabled()
  const argv = process.argv.slice(2)
  const { values } = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, options: {
    input: { type: 'string' }, 'out-dir': { type: 'string', default: 'dist-site' },
    'page-size': { type: 'string', default: '20' }, 'include-saved-ai': { type: 'boolean' },
  } })
  const size = values['page-size']
  const pageSize = Number(size)
  if (!/^[1-9]\d*$/.test(size) || !Number.isSafeInteger(pageSize)) throw new Error('--page-size 须为正整数')
  const outDir = values['out-dir']
  if (!outDir.trim()) throw new Error('--out-dir 须指定输出目录')
  let snapshot: SiteDataSnapshot
  if (values.input !== undefined) {
    const path = await realpath(values.input)
    const destination = await realpath(outDir).catch(() => resolve(outDir))
    if (path.startsWith(destination + sep)) throw new Error('输入快照不能位于输出目录内')
    const data = await readFile(path, 'utf8')
    try { snapshot = JSON.parse(data) } catch { throw new Error('输入快照不是有效 JSON') }
    if (snapshot?.modelCallsEnabled !== (enabled || values['include-saved-ai'] === true)) throw new Error('输入快照与 MODEL_CALLS_ENABLED 不一致')
  } else {
    const pool = createPool()
    try { snapshot = await exportPublicSiteSnapshot(pool, { includeSavedAi: values['include-saved-ai'] }) }
    catch { throw new Error('读取 PostgreSQL 公开快照失败') }
    finally { await pool.end() }
  }
  const { buildId, generatedAt, modelCallsEnabled, counts, manifestFile } = await buildSite(snapshot, { outDir, pageSize })
  console.log(JSON.stringify({ buildId, generatedAt, modelCallsEnabled, counts, manifestFile }))
}

main().catch(error => {
  const message = error?.constructor === Error && !('code' in error) ? error.message : '静态站构建失败'
  console.error(JSON.stringify({ error: message }))
  process.exitCode = 1
})
