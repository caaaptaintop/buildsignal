import {applyLimit} from '../shared/reading-policy.js'
import type {PoolClient} from 'pg'
import type {PublicArticle} from '../contracts/index.js'
import {hash} from '../ai/types.js'
import {revisionInputs} from '../ai/decision.js'
import {sourceIdentity} from '../site/local-sources.js'

// Pinned review set. Never accept a digest from the imported rows themselves.
const edition = '45a067503aba31a7e761949f71189c59dc064f0b7b5473f9f3938d9319ba70ac'
const trusted = new WeakMap<PublicArticle,string>()
export function verifiedEdition(a:PublicArticle){return trusted.get(a)===hash(a)}
export function verifySet(rows:{payload:string}[]){
  if (rows.length!==937 || hash(rows.map(x=>x.payload).sort())!==edition) throw Error('edition_seal')
}
export async function loadEditions(db:PoolClient,articles:PublicArticle[]){
  if (!(await db.query("SELECT to_regclass('article_local_editions') AS t")).rows[0]?.t) return
  const {rows}=await db.query(`WITH i AS (${revisionInputs})
    SELECT x.article_id,x.payload,i."contentHash" AS revision FROM article_local_editions x LEFT JOIN i ON i.id=x.article_id`)
  if (!rows.length && !(await db.query('SELECT 1 FROM release_import LIMIT 1')).rowCount) return
  verifySet(rows)
  const current=new Map(articles.map(a=>[a.id,a]))
  for(const r of rows){
    const a=current.get(r.article_id)
    if(!a || a.decision || a.ai)continue
    const [revision,identity,decision,ai,official]=JSON.parse(r.payload)
    if(revision!==r.revision || identity!==sourceIdentity(a))continue
    if(official)a.officialClassification=official
    else a.decision=decision
    if(ai)a.ai=ai
    applyLimit(a)
    trusted.set(a,hash(a))
  }
}
