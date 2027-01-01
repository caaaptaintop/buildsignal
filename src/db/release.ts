import type {PoolClient} from 'pg'
import {createHash} from 'node:crypto'
import {readFileSync, readdirSync, lstatSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {migrateClient} from './migrate.js'
import {readSnapshot} from './snapshot.js'
import {verifySet,verifiedEdition} from './editions.js'
import {revisionInputs} from '../ai/decision.js'
import type {SiteDataSnapshot} from '../contracts/index.js'

export const releaseRoot=fileURLToPath(new URL('../../',import.meta.url))
export const digest=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex')
export function requireRelease(ok:unknown):asserts ok {if(!ok)throw Error('release_gate')}
export function runtimeHash(root=releaseRoot){
  const files:string[]=['package.json','package-lock.json','tsconfig.json']
  function visit(path:string){
    for(const e of readdirSync(join(root,path),{withFileTypes:true})){
      const name=path+'/'+e.name
      if(e.isDirectory())visit(name)
      else {requireRelease(e.isFile()); files.push(name)}
    }
  }
  visit('src');visit('db')
  return digest(JSON.stringify(files.sort().map(f=>{
    requireRelease(lstatSync(join(root,f)).isFile())
    return [f,digest(readFileSync(join(root,f)))]
  })))
}
export function snapshotHash(s:SiteDataSnapshot){
  return digest(JSON.stringify({...s,generatedAt:undefined}))
}
export const importTables=['articles','article_ai_decisions','article_ai_enrichments','article_ai_holds','article_ai_versions','article_ai_release_guard','article_local_editions'] as const
const existing=['schema_migrations','sources','source_columns','articles','article_ai_decisions','article_ai_enrichments',
  'event_clusters','event_cluster_articles','daily_briefs','collect_runs','collect_diagnostics','llm_usage_ledger']
export async function fingerprint(db:PoolClient,after=false){
  await db.query("SET LOCAL TIME ZONE 'Asia/Shanghai'")
  const sums=[]
  const migrated=(await db.query('SELECT 1 FROM schema_migrations WHERE version=10')).rowCount
  const queue=(await db.query("SELECT to_regclass('public.collection_repairs') IS NOT NULL AS present")).rows[0].present
  requireRelease(Boolean(migrated)===queue)
  for(const t of [...existing,...(after?importTables.slice(3):[]),...(queue?['collection_repairs']:[])]){
    const row=(await db.query(`SELECT count(*) n,encode(sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h COLLATE "C"),''),'UTF8')),'hex') h
      FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') h FROM public.${t} t) u`)).rows[0]
    sums.push([t,row.n,row.h])
  }
  const seq=await db.query('SELECT last_value::bigint+is_called::int AS next FROM public.articles_id_seq')
  return digest(JSON.stringify([sums,seq.rows[0].next]))
}
export interface Transfer {
  localBaseline?:string;format:1;final:boolean;runtime:string;before:string;after:string;snapshot:string;backup:string;previousBuild:string
  slot:string;rollBack:string;root:string;cluster:string;next:number;records:Record<typeof importTables[number],unknown[]>
}
export async function installTransfer(db:PoolClient,plan:Transfer,sha:string,owned:()=>void){
  requireRelease(plan.format===1 && plan.runtime===runtimeHash() && Number.isSafeInteger(plan.next) && plan.next>0)
  const {rows:[server]}=await db.query(`SELECT current_database() db, current_user actor, current_setting('port') port,
    current_setting('listen_addresses') listen,inet_server_addr() IS NULL local,system_identifier::text cluster FROM pg_control_system()`)
  const simulation=server.local && server.db==='formal_test' && server.actor==='fixture' && server.port==='55969' && !server.listen
  requireRelease(simulation || (server.db==='construction_watch' && server.port==='5432' && server.local && digest(server.cluster)===plan.cluster &&
    plan.final===true && digest(process.cwd())===plan.root && process.env.MODEL_CALLS_ENABLED==='false' &&
    process.env.RELEASE_AUTHORIZATION==='IMPORT:construction_watch:'+sha && digest(JSON.stringify(plan))===sha))
  await db.query("SET LOCAL lock_timeout='5s'")
  await db.query("SELECT pg_advisory_xact_lock(hashtext('construction_watch.migrate'))")
  await db.query("SELECT pg_advisory_xact_lock(hashtext('construction_watch.m3.daily_budget'))")
  await db.query('LOCK TABLE '+existing.join(',')+' IN SHARE ROW EXCLUSIVE MODE')
  if((await db.query("SELECT to_regclass('public.release_import') t")).rows[0].t){
    const prior=await db.query('SELECT 1 FROM release_import WHERE digest=$1 AND approved_snapshot=$2',[sha,plan.snapshot])
    requireRelease(prior.rowCount===1 && await fingerprint(db,true)===plan.after)
    return 'unchanged'
  }
  requireRelease(await fingerprint(db)===plan.before)
  owned()
  await migrateClient(db)
  for(const table of importTables){
    const rows=plan.records[table]
    requireRelease(Array.isArray(rows))
    for(let n=0;n<rows.length;n+=80){
      const batch=rows.slice(n,n+80)
      const inserted=await db.query(`INSERT INTO public.${table} ${table==='articles'?'OVERRIDING SYSTEM VALUE':''}
        SELECT * FROM jsonb_populate_recordset(null::public.${table},$1::jsonb)`,[JSON.stringify(batch)])
      requireRelease(inserted.rowCount===batch.length)
    }
  }
  requireRelease((await db.query('SELECT max(id)<$1 AND $1>(SELECT last_value FROM articles_id_seq) ok FROM articles',[plan.next])).rows[0].ok)
  await db.query('ALTER TABLE public.articles ALTER COLUMN id RESTART WITH '+plan.next)
  requireRelease(!(await db.query(`WITH i AS (${revisionInputs}) SELECT 1 FROM i LEFT JOIN article_ai_release_guard g ON g.article_id=i.id
    WHERE g.article_id IS NULL OR g.content_hash IS NOT NULL AND g.content_hash<>i."contentHash" LIMIT 1`)).rowCount)
  const editions=await db.query('SELECT payload FROM article_local_editions')
  verifySet(editions.rows)
  requireRelease(await fingerprint(db,true)===plan.after)
  const snapshot=await readSnapshot(db,true)
  requireRelease(snapshotHash(snapshot)===plan.snapshot)
  requireRelease(snapshot.articles.filter(verifiedEdition).length===editions.rowCount)
  await db.query('INSERT INTO release_import(digest,approved_snapshot,previous_build,previous_slot,runtime_hash,root_hash,cluster_hash,rollback_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[sha,plan.snapshot,plan.previousBuild,plan.slot,plan.runtime,plan.root,plan.cluster,plan.rollBack])
  owned()
  return 'imported'
}
