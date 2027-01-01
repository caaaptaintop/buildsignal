import {readFileSync, lstatSync, realpathSync} from 'node:fs'
import {dirname,join,isAbsolute} from 'node:path'
import {pathToFileURL} from 'node:url'
import pg from 'pg'
import {digest,installTransfer,runtimeHash,requireRelease,type Transfer} from '../db/release.js'
import {acquireLock} from '../scheduler/lock.js'
import {dueSlots,hours,slotTime} from '../scheduler/slots.js'
import {beijingDay} from '../ai/types.js'
import {transaction} from '../db/pool.js'

function privateFile(path:string) {
  const s=lstatSync(path)
  requireRelease(isAbsolute(path)&&realpathSync(path)===path&&s.isFile()&&s.nlink===1&&s.uid===process.getuid!()&&!(s.mode&0o077))
  return readFileSync(path)
}
export function parseApproval(args:string[],env:NodeJS.ProcessEnv){
  const [file,approval]=args
  requireRelease(args.length===2 && env.MODEL_CALLS_ENABLED==='false' && env.DATABASE_URL==='postgres://localhost:5432/construction_watch' &&
    /^--approve-import=[a-f0-9]{64}$/.test(approval) && env.RELEASE_AUTHORIZATION==='IMPORT:construction_watch:'+approval.slice('--approve-import='.length))
  const parent=lstatSync(dirname(file))
  requireRelease(parent.isDirectory() && parent.uid===process.getuid!() && !(parent.mode&0o077))
  const bytes=privateFile(file),sha=digest(bytes)
  requireRelease(approval==='--approve-import='+sha)
  const plan:Transfer=JSON.parse(bytes.toString())
  requireRelease(plan.final===true && digest(JSON.stringify(plan))===sha && plan.backup===digest(privateFile(join(dirname(file),'full.dump'))))
  return {plan,sha}
}
export function verifySlot(root:string,plan:Pick<Transfer,'slot'|'previousBuild'|'rollBack'>,now=new Date()){
  const state=JSON.parse(readFileSync(join(root,'var/scheduler/state.json'),'utf8'))
  requireRelease(state.lastDeploymentId && state.lastPreviewUrl && digest(JSON.stringify([state.lastDeploymentId,state.lastPreviewUrl]))===plan.rollBack)
  requireRelease(state.lastSuccessSlotKey===plan.slot && state.lastBuildId===plan.previousBuild && !state.firstPendingSlotKey &&
    !state.consecutiveFailures && !state.nextRetryAt && !dueSlots(now,plan.slot,null).length &&
    hours.every(h=>Math.abs(slotTime(beijingDay(now)+'@'+String(h).padStart(2,'0')+':00')-+now)>300000))
}
type Switch = (lock:NonNullable<ReturnType<typeof acquireLock>>,root:string,plan:Transfer)=>string
export async function main(switchFiles?:Switch){
  const {plan,sha}=parseApproval(process.argv.slice(2),process.env)
  const root=realpathSync(process.cwd())
  requireRelease(root===process.cwd() && digest(root)===plan.root &&
    !process.env.SCHEDULER_STATE_PATH && !process.env.GOOGLE_API_KEY && !process.env.OPENAI_API_KEY && !process.env.DEEPSEEK_API_KEY)
  requireRelease(switchFiles)
  verifySlot(root,plan)
  const pool=new pg.Pool({host:'/tmp',port:5432,database:'construction_watch',max:1,ssl:false,options:'-c search_path=public -c timezone=Asia/Shanghai'})
  try{
    const x=await pool.query(`SELECT current_database() AS db,inet_server_addr() IS NULL AS local,current_setting('port') port,
      current_user=pg_get_userbyid(datdba) AS owner,system_identifier::text AS cluster FROM pg_database,pg_control_system() WHERE datname=current_database()`)
    const r=x.rows[0]
    requireRelease(r.db==='construction_watch'&&r.local&&r.port==='5432'&&r.owner&&digest(r.cluster)===plan.cluster)
    const lock=acquireLock(join(root,'var/scheduler/publish.lock'),plan.slot)
    requireRelease(lock)
    try{
      const guard=()=>lock.owned(()=>verifySlot(root,plan))
      let sealed:string|undefined
      const status=await transaction(pool,async db=>{
        guard()
        const result=await installTransfer(db,plan,sha,guard)
        guard()
        if(result==='imported'){
          requireRelease(plan.localBaseline)
          sealed=switchFiles(lock,root,plan)
          requireRelease(/^[0-9a-f]{64}$/.test(sealed))
        }
        lock.owned(()=>requireRelease(runtimeHash(root)===plan.runtime))
        guard()
        return result
      })
      console.log(JSON.stringify({status,sealed,modelCalls:0}))
    }finally{lock.release()}
  }finally{await pool.end()}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(()=>{
  console.error('首发须用独立 switch.mjs 同锁入口');process.exitCode=1
})
