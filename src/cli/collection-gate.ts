import type {AdapterColumnResult,ColumnDefinition,ColumnDiagnostic,CandidateArticle} from '../contracts/index.js'
import type {createSafeFetcher} from '../shared/http.js'
import {detailKey,type Repair} from '../db/repairs.js'
import {auditUrl} from '../shared/url.js'

const systemicRatio = 0.25
type ColumnKey=Pick<ColumnDefinition,'sourceId'|'columnId'>
// 断网时各栏只是“列表待补采”，也要算作失败，否则空跑一轮会被记成更新成功。
export function isSystemic(columns:ColumnKey[],failed:ColumnKey[]){
  if(columns.length<=1)return false
  const lost=new Set(failed.map(c=>c.sourceId+'/'+c.columnId)).size
  const sources=new Set(columns.map(c=>c.sourceId)).size
  return lost>columns.length*systemicRatio||new Set(failed.map(c=>c.sourceId)).size>sources*systemicRatio
}

type Evidence=ReturnType<ReturnType<typeof createSafeFetcher>['failures']>
export function classifyColumn(column:ColumnDefinition,stats:AdapterColumnResult['stats']|null,
  articles:CandidateArticle[],notices:ColumnDiagnostic[],http:Evidence,unknown:boolean,targeted:boolean){
  const {sourceId,columnId}=column
  const issues:Repair[]=[]
  const failed=articles.filter(a=>a.bodyStatus==='fetch_failed')
  const lists=notices.filter(d=>d.kind==='column_failed'||(d.kind==='parse_error'&&Number.isInteger(d.evidence?.page)))
  const errors=notices.filter(d=>d.evidence?.bodyStatus==='fetch_failed'&&d.kind==='parse_error')
  const blocking=notices.filter(d=>d.kind==='column_failed' ||
    (d.kind==='parse_error' && (Number.isInteger(d.evidence?.page) || !d.url || d.evidence?.bodyStatus === 'fetch_failed')))
  const hard=(reason:string,detail?:string)=>({issues:[] as Repair[],blocked:reason,...(detail?{detail}:{})})
  if(http.fatal||unknown)return hard(http.fatal??'unknown',http.fatalReason)
  if(http.oversized){
    // A bounded re-page must be confirmed by the adapter; size itself is never a network exception.
    const split=(stats as {listFallbacks?:{reason:string}[]}|null)?.listFallbacks
    if(sourceId!=='official-jiangxi'||columnId!=='public-notices'||lists.length||
      split?.length!==http.oversized||!split.every(s=>s.reason==='response_too_large'))return hard('response_too_large')
  }
  if(blocking.length!==lists.length+errors.length||errors.length!==failed.length||lists.length>1)return hard('data')
  if(stats&&[stats.listItemsFound,stats.detailPagesFetched,stats.pagesFetched].some(n=>!Number.isSafeInteger(n)||n<0))return hard('data')
  const pending=[...http.pending]
  for(const a of failed){
    const i=pending.findIndex(x=>x.url===a.originalUrl)
    const j=errors.findIndex(e=>e.url===auditUrl(a.originalUrl))
    if(i<0||j<0)return hard('unverified_detail')
    errors.splice(j,1)
    issues.push({sourceId,columnId,target:detailKey(a.originalUrl),code:pending.splice(i,1)[0].code})
  }
  if(pending.length!==lists.length)return hard('unverified_list')
  if(lists.length){
    if(articles.length||stats?.pagesFetched||stats?.listItemsFound||failed.length||
      Number(lists[0].evidence?.page)>1||Number(lists[0].evidence?.offset)>0)return hard('mixed_list')
    issues.push({sourceId,columnId,target:'list',code:pending[0].code})
  }else{
    const noNewDetails = !targeted && !!stats && !stats.detailPagesFetched && !failed.length && stats.detailSkipped === stats.listItemsFound
    if(!stats||!stats.pagesFetched||!stats.listItemsFound||(!targeted&&!(stats.detailPagesFetched+failed.length)&&!noNewDetails)||
      articles.length>stats.detailPagesFetched+failed.length||
      failed.length+stats.detailPagesFetched>stats.listItemsFound)return hard('data')
    if(!targeted&&!noNewDetails&&failed.length >= 3 && failed.length*10>stats.detailPagesFetched+failed.length)return hard('detail_ratio')
  }
  const isolated = new Set(notices.filter(d =>
    ['missing_date','date_conflict','unknown_template','parse_error'].includes(d.kind) &&
    d.evidence?.bodyStatus !== 'fetch_failed' && d.url).map(d => d.url))
  const total = stats?.detailSkipped === undefined
    ? stats?.listItemsFound || articles.length
    : Math.max(articles.length, stats.listItemsFound - stats.detailSkipped)
  if (!targeted && isolated.size >= 3 && isolated.size * 2 > total) return hard('template')
  if(new Set(issues.map(i=>i.target)).size!==issues.length)return hard('duplicate')
  return {issues,blocked:null}
}
