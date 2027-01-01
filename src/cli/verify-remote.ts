import { parseArgs } from 'node:util'
import { readManifest } from '../publish/manifest.js'
import { verifyRemoteDeployment } from '../publish/verify.js'

async function main() {
  const { values } = parseArgs({ options: { url: { type: 'string' }, manifest: { type: 'string', default: 'dist-site/build-manifest.json' } } })
  if (!values.url) throw new Error()
  const report = await verifyRemoteDeployment(values.url, await readManifest(values.manifest))
  console.log(JSON.stringify(report))
  if (!report.verified) process.exitCode = 1
}

main().catch(() => {
  console.error(JSON.stringify({ modelCallsEnabled: false, verified: false, checks: [], error: '核验参数或本地清单无效' }))
  process.exitCode = 1
})
