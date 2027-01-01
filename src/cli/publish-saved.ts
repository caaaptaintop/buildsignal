import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { digest, releaseRoot, requireRelease, runtimeHash } from '../db/release.js'
import { defaultSiteBaseUrl,readConfig } from '../shared/config.js'
import { receiptForLog,tick } from '../scheduler/tick.js'
import { verifySlot } from './import-release.js'

export function savedArgs(args:string[],env:NodeJS.ProcessEnv) {
  const [action,sha]=args
  requireRelease(args.length===2 && (action==='check'||action==='publish') && /^[a-f0-9]{64}$/.test(sha))
  requireRelease(env.MODEL_CALLS_ENABLED==='false' && !env.SCHEDULER_STATE_PATH && !env.OPENAI_API_KEY &&
    !env.GOOGLE_API_KEY && !env.DEEPSEEK_API_KEY && env.CF_PAGES_PROJECT_NAME==='construction-watch' && env.CF_PAGES_BRANCH==='main')
  if(action==='publish')requireRelease(env.RELEASE_AUTHORIZATION==='PUBLISH:construction-watch:main:'+sha && env.CLOUDFLARE_API_TOKEN)
  return {sha,dryRun:action==='check'}
}

async function main() {
  const {sha,dryRun}=savedArgs(process.argv.slice(2),process.env)
  const root=realpathSync(releaseRoot)
  requireRelease(root===process.cwd()&&!root.includes('/var/expansion-') &&
    readConfig().databaseUrl==='postgres://localhost:5432/construction_watch' && readConfig().siteBaseUrl===defaultSiteBaseUrl)
  // The identity check, snapshot and privacy scan must all use the same pinned local target.
  const pool=new pg.Pool({host:'/tmp',port:5432,database:'construction_watch',max:1,ssl:false,
    options:'-c search_path=public -c timezone=Asia/Shanghai -c default_transaction_read_only=on'})
  try{
    const {rows:[r]}=await pool.query(`SELECT approved_snapshot,previous_build,previous_slot,rollback_hash,runtime_hash,root_hash,cluster_hash,system_identifier::text AS cluster FROM release_import,pg_control_system() WHERE digest=$1
      AND current_database()='construction_watch' AND inet_server_addr() IS NULL AND current_user=(SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AND current_setting('port')='5432'`,[sha])
    const state=JSON.parse(readFileSync(join(root,'var/scheduler/state.json'),'utf8'))
    requireRelease(r && r.root_hash===digest(root) && r.cluster_hash===digest(r.cluster) && r.runtime_hash===runtimeHash() && r.previous_slot===state.lastSuccessSlotKey)
    verifySlot(root,{rollBack:r.rollback_hash,slot:state.lastSuccessSlotKey,previousBuild:r.previous_build})
    const report=await tick({projectName:'construction-watch',branch:'main',maxPages:1,manual:true,republish:true,
      skipCollect:true,skipEnrich:true,savedSnapshot:r.approved_snapshot,priorBuild:r.previous_build,dryRun},{savedPool:pool})
    console.log(JSON.stringify(receiptForLog(report)))
    if(report.status!==(dryRun?'dry_run':'success'))process.exitCode=1
  }finally{await pool.end()}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(()=>{
  console.error('首发授权、目标或班次校验失败');process.exitCode=1
})
