import {createHash} from 'node:crypto'
import type {Pool,PoolClient} from 'pg'
import type {ColumnDefinition} from '../contracts/index.js'
import {canonicalizeUrl} from '../shared/url.js'

type Column = Pick<ColumnDefinition,'sourceId'|'columnId'>
export type Repair = Column & {target:string;code:string}
export type Claim = Column & {target:string;attempts:number}
export const maskKey=(text:string)=>createHash('sha256').update(text).digest('hex')
export const detailKey=(url:string)=>maskKey(canonicalizeUrl(url))

// 官网已删除或跳往外站的单篇，连续三次确认后不再告警，也不计入积压；仍随正常班次顺带复查。
const deadCodes=['http_404','http_410','redirect_host']
const settled=(r:{target:string;code:string;failures:number})=>r.target!=='list'&&r.failures>=3&&deadCodes.includes(r.code)

// 73 enabled columns, ~1,400 detail requests per slot. Never accept a degraded majority of a small feed.
export function tolerable(columns:number,details:number,failures:Repair[]){
  const affected=new Set(failures.map(x=>x.sourceId+'/'+x.columnId)).size
  const sources=new Set(failures.map(x=>x.sourceId)).size
  const lists=failures.filter(x=>x.target==='list').length
  const lost=failures.length-lists
  return affected<=3 && affected*20<=columns && sources<=2 && lists<=1 && lost<=3 && lost*100<=details
}

// Claim before I/O. A crash consumes the reservation; a stale lock cannot create unlimited attempts.
export async function claimRepair(db:Pool,now:Date):Promise<Claim|undefined>{
  const {rows}=await db.query<Claim>(`WITH due AS (
    SELECT r.source_id,r.column_id,r.target FROM collection_repairs r JOIN source_columns c USING(source_id,column_id)
    WHERE c.enabled AND r.last_code<>'blocked' AND r.attempts<3 AND r.due_at<=$1
    AND NOT EXISTS (SELECT 1 FROM collection_repairs b WHERE b.source_id=r.source_id
      AND b.column_id=r.column_id AND b.target='list' AND b.last_code='blocked')
    ORDER BY due_at,r.source_id,r.column_id,r.target
    LIMIT 1 FOR UPDATE OF r SKIP LOCKED)
    UPDATE collection_repairs r SET attempts=r.attempts+1,
    due_at=CASE r.attempts WHEN 0 THEN $1::timestamptz+interval '30 minutes'
      WHEN 1 THEN $1::timestamptz+interval '60 minutes' END
    FROM due WHERE (r.source_id,r.column_id,r.target)=(due.source_id,due.column_id,due.target)
    RETURNING r.source_id AS "sourceId",r.column_id AS "columnId",r.target,r.attempts`,[now])
  return rows[0]
}

export async function reconcile(db:PoolClient,c:Column,run:number,issues:Repair[],ok:string[],seen:string[],listOK:boolean,
  now:Date,claim?:Claim){
  const args=[c.sourceId,c.columnId]
  const cleared=await db.query(`DELETE FROM collection_repairs WHERE source_id=$1 AND column_id=$2
    AND target=ANY($3::text[]) AND last_run<$4 AND ($5::boolean OR last_code<>'blocked')
    RETURNING target`,[...args,listOK?[...ok,'list']:ok,run,!claim])
  // A missing item, failed list probe or filtered publisher never proves that a detail recovered.
  if(claim && !cleared.rows.some(r=>r.target===claim.target)&&!issues.some(r=>r.target===claim.target)){
    issues.push({...claim,code:issues.find(x=>x.target==='list')?.code??(seen.includes(claim.target)?'invalid':'not_seen')})
  }
  // 列表正常且已不再列出的死链，没有可补采的对象。
  if(listOK){
    await db.query(`DELETE FROM collection_repairs WHERE source_id=$1 AND column_id=$2 AND target<>'list'
      AND last_run<$3 AND last_code=ANY($4::text[]) AND NOT target=ANY($5::text[])`,
      [...args,run,deadCodes,[...issues.map(i=>i.target),...seen]])
    // 非死链单篇已耗尽 3 次补采且滑出正常列表窗口超过 72 小时，自动清理归档（排除暂停/TLS 阻断项）。
    await db.query(`DELETE FROM collection_repairs r
      USING collect_runs cr
      WHERE r.source_id=$1 AND r.column_id=$2 AND r.target<>'list'
        AND r.last_run=cr.id AND r.last_run<$3
        AND r.attempts>=3 AND r.due_at IS NULL
        AND r.last_code<>'blocked' AND r.last_code NOT LIKE 'tls%'
        AND NOT (r.last_code=ANY($4::text[]))
        AND NOT (r.target=ANY($5::text[]))
        AND COALESCE(cr.finished_at, cr.started_at) < $6::timestamptz - interval '72 hours'`,
      [...args,run,deadCodes,[...issues.map(i=>i.target),...seen],now])
  }
  for(const item of issues){
    if(claim&&claim.target!=='list'&&item.target!==claim.target)continue
    await db.query(`INSERT INTO collection_repairs(source_id,column_id,target,failures,due_at,last_run,last_code)
      VALUES($1,$2,$3,1,$4::timestamptz+interval '10 minutes',$5,$6)
      ON CONFLICT(source_id,column_id,target) DO UPDATE SET failures=CASE
          WHEN excluded.last_code=ANY($7::text[]) AND NOT collection_repairs.last_code=ANY($7::text[]) THEN 1
          WHEN excluded.last_code='not_seen' AND collection_repairs.last_code=ANY($7::text[]) THEN collection_repairs.failures
          ELSE collection_repairs.failures+1 END,
        last_run=excluded.last_run,last_code=CASE WHEN collection_repairs.last_code='blocked' THEN 'blocked'
          WHEN excluded.last_code='not_seen' AND collection_repairs.last_code=ANY($7::text[]) THEN collection_repairs.last_code
          ELSE excluded.last_code END,
        due_at=CASE WHEN collection_repairs.due_at IS NOT NULL THEN greatest(collection_repairs.due_at,excluded.due_at) END
      WHERE collection_repairs.last_run<excluded.last_run`,[...args,item.target,now,run,item.code,deadCodes])
  }
  return cleared.rowCount??0
}

export async function stopRepair(db:Pool,c:Claim){
  await db.query('UPDATE collection_repairs SET due_at=NULL,last_code=\'blocked\' WHERE source_id=$1 AND column_id=$2 AND target=$3',
    [c.sourceId,c.columnId,c.target])
}
// Reconciliation has already removed verified successes. Count every remaining identity once,
// including exhausted details outside the current list window.
type Coverage = Column & {attempted:number}
export function withinBacklog(coverage:Coverage[], open:Repair[]){
  const counts=new Map<string,number>()
  for(const r of open){
    if(r.target==='list')continue
    const key=r.sourceId+'/'+r.columnId
    counts.set(key,(counts.get(key)??0)+1)
  }
  for(const c of coverage){
    const key=c.sourceId+'/'+c.columnId
    const count=counts.get(key)??0
    if(count>1?count*10>c.attempted:count===1&&c.attempted===0)return false
    counts.delete(key)
  }
  return !counts.size && tolerable(coverage.length,coverage.reduce((n,c)=>n+c.attempted,0),open)
}
export async function settledTargets(db:Pool){
  const {rows}=await db.query<{source:string;column:string;target:string;code:string;failures:number}>(
    `SELECT source_id AS source,column_id AS column,target,last_code AS code,failures FROM collection_repairs`)
  return new Set(rows.filter(settled).map(r=>[r.source,r.column,r.target].join('/')))
}
export async function repairStatus(db:Pool,coverage?:Coverage[],roundFailedKeys?:ReadonlySet<string>){
  const {rows}=await db.query<{source:ColumnDefinition['sourceId'];column:string;target:string;failures:number;attempts:number;nextAt:Date|null;code:string}>(`SELECT source_id AS source,column_id AS column,target,failures,attempts,
    due_at AS "nextAt",last_code AS code FROM collection_repairs ORDER BY source_id,column_id,target`)
  const activeForOutage=rows.filter(r=>{
    if(settled(r))return false
    const key=[r.source,r.column,r.target].join('/')
    if(r.target!=='list'&&r.attempts>=3&&!r.nextAt&&!roundFailedKeys?.has(key))return false
    return true
  }).map(r=>({sourceId:r.source,columnId:r.column,target:r.target,code:r.code}))
  const outage=coverage && !withinBacklog(coverage,activeForOutage)
  return {outage,pending:rows.length,backlog:rows.length>0,suspended:rows.some(r=>r.code==='blocked'),alerts:rows.filter(r=>!settled(r)&&(r.failures>=3||!r.nextAt)).map(r=>({...r,target:r.target.slice(0,12)}))}
}
