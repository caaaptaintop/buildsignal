import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { runAiPipeline } from '../ai/index.js'
import { limit } from '../ai/types.js'

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args, options: {
      'dry-run': { type: 'boolean' }, 'max-decisions': { type: 'string' }, 'decisions-only': { type: 'boolean' }, 'max-articles': { type: 'string' }, 'daily-cap': { type: 'string' },
      'brief-date': { type: 'string' }, 'skip-cluster': { type: 'boolean' }, 'force-cluster': { type: 'boolean' }, 'skip-brief': { type: 'boolean' }, 'force-brief': { type: 'boolean' },
    }
  })
  const result = await runAiPipeline({
    recentOnly: true, dryRun: values['dry-run'], briefDate: values['brief-date'], decisionsOnly: values['decisions-only'],
    maxDecisions: values['max-decisions'] === undefined ? undefined : limit(values['max-decisions'], 200),
    maxArticles: values['max-articles'] === undefined ? undefined : limit(values['max-articles'], 80),
    dailyCap: values['daily-cap'] === undefined ? undefined : limit(values['daily-cap'], Infinity),
    skipCluster: values['skip-cluster'], forceCluster: values['force-cluster'], skipBrief: values['skip-brief'], forceBrief: values['force-brief']
  })
  console.log(JSON.stringify(result))
  if (result.modelCallsEnabled && Object.keys(result.errors).length) process.exitCode = 1
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => { console.error(JSON.stringify({ error: 'invalid_arguments_or_ai_pipeline_failure' })); process.exitCode = 1 })
}
