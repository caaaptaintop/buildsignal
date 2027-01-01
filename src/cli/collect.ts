import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type { Pool } from 'pg'
import type { AdapterColumnResult, ColumnDiagnostic } from '../contracts/index.js'
import { loadAdapter } from '../adapters/registry.js'
import { assessArticle, hasBodyBlocks, saveDiagnostics, upsertArticle } from '../db/articles.js'
import { createPool, transaction } from '../db/pool.js'
import { syncWhitelist } from '../db/whitelist.js'
import { isModelCallsEnabled } from '../shared/config.js'
import { LostLockError } from '../scheduler/lock.js'
import { createSafeFetcher, TransportFailure } from '../shared/http.js'
import type { HttpAuditEntry } from '../shared/http.js'
import { auditUrl, canonicalizeUrl } from '../shared/url.js'
import { sources } from '../sources/whitelist.js'

import {knownEmptyNotice} from '../db/known-empty.js'
import {classifyColumn,isSystemic} from './collection-gate.js'
import {maskKey,detailKey,reconcile,repairStatus,settledTargets,type Claim,type Repair} from '../db/repairs.js'

interface RunOptions { scheduled?:'slot'|Claim; owned?:()=>void; clock?:()=>Date; source?: string; column?: string; maxPages: number; dryRun: boolean }

// 同一信源的适配器共用限速时钟，即使主机不同也不能并行。
export function groupColumnsByHost<T extends {sourceId: string; allowedHosts: readonly string[]}>(columns: readonly T[]) {
  const groups: T[][] = []
  for (const column of columns) {
    const matched = groups.filter(g => g.some(existing => existing.sourceId === column.sourceId || existing.allowedHosts.some(host => column.allowedHosts.includes(host))))
    if (!matched.length) groups.push([column])
    else {
      const merged = [...matched.flat(), column]
      for (const group of matched) groups.splice(groups.indexOf(group), 1)
      groups.push(merged)
    }
  }
  return groups
}

const plainTitle = (text: string) => text.replace(/[\s…]|\.{3,}$/g, '')
export function retitled(saved: string, listed?: string) {
  const a = plainTitle(saved), b = plainTitle(listed ?? '')
  // 列表常截短标题或省掉前缀，这不算改标题；列表比已存标题多出内容才算。
  return b !== '' && !a.includes(b)
}

function briefError(error: unknown): string {
  const message = error instanceof Error ? error.message : error
  if (typeof message !== 'string') return '未知异常'
  return message.split(/[\r\n]/, 1)[0]
    .replace(/\b[a-z][a-z\d+.-]*:\/\/\S+/gi, '[地址]')
    .replace(/(?:authorization|bearer|basic\s|cookie|token|secret|passw(?:or)?d|credential|signature|api[_-]?key|session[_-]?id|密钥|口令|密码|凭据|令牌).*/i, '[已脱敏]')
    .replace(/[a-z\d_+/=.-]{32,}/gi, '[已脱敏]')
    .slice(0, 160)
}

export function parseCollectArgs(args: string[]): RunOptions {
  const { values } = parseArgs({ args, options: { source: { type: 'string' }, column: { type: 'string' },
    'max-pages': { type: 'string' }, 'dry-run': { type: 'boolean' } } })
  const n = values['max-pages'] ?? '1'
  if (!/^[1-9]\d*$/.test(n) || !Number.isSafeInteger(Number(n))) throw new Error('--max-pages 需要正整数')
  return { source: values.source, column: values.column, maxPages: Number(n), dryRun: values['dry-run'] ?? false }
}

export async function collect(options: RunOptions, pool: Pool) {
  isModelCallsEnabled()
  const modelCallsEnabled = false as const
  const scheduled=options.scheduled
  const claim=typeof scheduled==='object'?scheduled:undefined
  if(scheduled&&(options.dryRun||options.source||options.column))throw Error('补采参数无效')
  const repairs:Repair[]=[]
  const blocked:string[]=[]
  const blockedColumns:{source:ColumnDiagnostic['sourceId'];column:string;reason:string;detail?:string}[]=[]
  const columns = sources.flatMap(s => s.columns).filter(c => c.enabled && (!claim||c.sourceId===claim.sourceId&&c.columnId===claim.columnId)
    && (options.source === undefined || c.sourceId === options.source)
    && (options.column === undefined || c.columnId === options.column))
  if (!columns.length) throw new Error('没有匹配的启用栏目')
  const clearedByColumn = columns.map(() => 0)
  const runId = options.dryRun ? null : await transaction(pool, async client => {
    if(!claim)await syncWhitelist(client)
    return (await client.query<{ id: number }>('INSERT INTO collect_runs DEFAULT VALUES RETURNING id')).rows[0].id
  })
  const exclusions: ColumnDiagnostic[] = []
  const diagnostics: ColumnDiagnostic[] = []
  const auditByColumn: HttpAuditEntry[][] = columns.map(() => [])
  const results: Array<{sourceId:(typeof columns)[number]['sourceId'];columnId:string;stats:AdapterColumnResult['stats']|null;published:number;quarantined:number;invalid?:number}> = []
  const rejected = (r: typeof results[number]) => r.quarantined + (r.invalid ?? 0)
  const collectColumn = async (c: typeof columns[number], columnIndex: number) => {
    options.owned?.()
    const fetcher = createSafeFetcher({ allowedHosts: c.allowedHosts, entryUrl: c.entryUrl, listEndpoint: c.listEndpoint, allowedExactPostUrls: c.allowedExactPostUrls })
    let unknown=false
    const targeted=!!claim&&claim.target!=='list'
    const stopped = claim && !targeted ? (await pool.query(
      "SELECT target FROM collection_repairs WHERE source_id=$1 AND column_id=$2 AND last_code='blocked'",
      [c.sourceId,c.columnId])).rows.map(row=>row.target) : []
    const recent = scheduled === 'slot' && !claim && runId !== null ? new Map((await pool.query<{canonical_url:string;title:string}>(
      `SELECT a.canonical_url,a.title FROM articles a WHERE a.source_id=$1
       AND a.publication_status='published' AND a.collected_at > clock_timestamp()-interval '20 hours'`, [c.sourceId])).rows.map(r => [detailKey(r.canonical_url), r.title])) : new Map<string,string>()
    if (recent.size) {
      const open = new Set((await pool.query<{target:string}>(
        `SELECT target FROM collection_repairs WHERE source_id=$1 AND column_id=$2`, [c.sourceId, c.columnId])).rows.map(r => r.target))
      for (const target of open) recent.delete(target)
    }
    // 官网常以“（更正）”“（修订）”改标题重发同一地址，标题对不上就重新抓取。
    const shouldFetch = (url:string, title?:string) => !stopped.includes(detailKey(url))
      && (!recent.has(detailKey(url)) || retitled(recent.get(detailKey(url))!, title))
    const skipped = new Set<string>()
    const select = targeted ? (url:string)=>detailKey(url)===claim!.target
      : (stopped.length || recent.size) ? shouldFetch : undefined
    const wantDetail = select && ((url:string, title?:string) => {
      if (!URL.canParse(url)) return true
      const wanted = select(url, title)
      if (!wanted) skipped.add(detailKey(url))
      return wanted
    })
    let stats: AdapterColumnResult['stats'] | null = null
    const decisions: NonNullable<ReturnType<typeof assessArticle>['record']>[] = []
    const notices: ColumnDiagnostic[] = []
    const excluded: ColumnDiagnostic[] = []
    let invalid = 0
    function exclude(url:string, reason:'external_video') {
      excluded.push({sourceId:c.sourceId,columnId:c.columnId,kind:'parse_error',severity:'info',
        message:'已核实排除，保留历史',evidence:{reason,identity:maskKey(url).slice(0,12)}})
    }
    try {
      const adapter = await loadAdapter(c.sourceId)
      if (!adapter) {
        notices.push({ sourceId: c.sourceId, columnId: c.columnId, severity: 'error', kind: 'column_failed',
          message: '适配器尚未注册', url: c.entryUrl })
      } else {
        const collectSingleTarget = async () => {
          const cache = new Map<string, Promise<unknown>>()
          const cachedFetchHtml: typeof fetcher.fetchHtml = (url, opts) => {
            const k = JSON.stringify(['html', opts?.method ?? 'GET', url, String(opts?.body ?? '')])
            let pending = cache.get(k) as Promise<{ url: string; html: string }> | undefined
            if (!pending) {
              pending = fetcher.fetchHtml(url, opts).catch(err => { cache.delete(k); throw err })
              cache.set(k, pending)
            }
            return pending
          }
          const cachedFetchJson: typeof fetcher.fetchJson = <T>(url: string, opts?: Parameters<typeof fetcher.fetchJson>[1]) => {
            const k = JSON.stringify(['json', opts?.method ?? 'GET', url, String(opts?.body ?? '')])
            let pending = cache.get(k) as Promise<{ url: string; data: T }> | undefined
            if (!pending) {
              pending = fetcher.fetchJson<T>(url, opts).catch(err => { cache.delete(k); throw err })
              cache.set(k, pending)
            }
            return pending
          }
          let latest = await adapter.collectColumn(c, { fetchHtml: cachedFetchHtml, fetchJson: cachedFetchJson, maxPages: 1, wantDetail })
          for (let probePages = 2; probePages <= options.maxPages; probePages++) {
            const hit = latest.articles.some(a => URL.canParse(a?.originalUrl) && detailKey(a.originalUrl) === claim!.target)
              || latest.diagnostics.some(d => d.url && URL.canParse(d.url) && detailKey(d.url) === claim!.target)
            const listBroken = latest.diagnostics.some(d => d.kind === 'column_failed') || Boolean(fetcher.failures().fatal)
            if (hit || listBroken || latest.stats.pagesFetched < probePages - 1) break
            skipped.clear()
            latest = await adapter.collectColumn(c, { fetchHtml: cachedFetchHtml, fetchJson: cachedFetchJson, maxPages: probePages, wantDetail })
          }
          return latest
        }
        const result = targeted && options.maxPages > 1
          ? await collectSingleTarget()
          : await adapter.collectColumn(c, { fetchHtml: fetcher.fetchHtml, fetchJson: fetcher.fetchJson, maxPages: options.maxPages, wantDetail })
        if (result.sourceId !== c.sourceId || result.columnId !== c.columnId) throw new Error('栏目身份不符')
        stats = result.stats
        // 地址无效的候选留给下面逐篇校验，不能连累整栏。
        if(result.articles.some(a=>URL.canParse(a?.originalUrl)&&(targeted?!select!(a.originalUrl):skipped.has(detailKey(a.originalUrl)))))throw Error('补采范围不符')
        for (const d of result.diagnostics) {
          if (c.sourceId === 'official-mohurd' && c.columnId === 'news' && d.kind === 'parse_error' &&
              d.severity === 'warn' && d.url && d.evidence?.knownVideo === true) {
            exclude(d.url,'external_video')
          } else notices.push({ ...d, sourceId:c.sourceId, columnId:c.columnId, ...(d.url ? {url:auditUrl(d.url)} : {}) })
        }
        // 适配器读列表时就丢弃的条目没有候选文章，同样算未通过校验。
        const candidates = new Set(result.articles.map(a => auditUrl(a?.originalUrl)))
        invalid += new Set(notices.filter(d => d.kind === 'parse_error' && d.url && !Number.isInteger(d.evidence?.page)
          && d.evidence?.bodyStatus !== 'fetch_failed' && !candidates.has(d.url)).map(d => d.url)).size
        if (select) stats.detailSkipped = skipped.size
        for (const a of result.articles) {
          try {
            const assessed = assessArticle(c, a)
            if (assessed.record && knownEmptyNotice(a, assessed.diagnostics)) {
              decisions.push({...assessed.record, quarantine:[], titleOnly:true})
              continue
            }
            if (assessed.record) decisions.push(assessed.record)
            else invalid++
            notices.push(...assessed.diagnostics)
          } catch (error) {
            invalid++
            notices.push({ sourceId: c.sourceId, columnId: c.columnId, severity: 'error', kind: 'parse_error',
              url: auditUrl(a?.originalUrl), message: '候选条目字段不符合契约', evidence: { error: briefError(error) } })
          }
        }
      }
    } catch (error) {
      unknown=!(error instanceof TransportFailure) ||
        (options.maxPages>1 && fetcher.getAuditLog().some(e=>e.status===200))
      notices.push({ sourceId: c.sourceId, columnId: c.columnId, severity: 'error', kind: 'column_failed',
        url: c.entryUrl, message: '栏目加载或解析失败', evidence: { pagesFetched: stats?.pagesFetched ?? null, error: briefError(error) } })
    }
    const gate=scheduled?classifyColumn(c,stats,decisions.map(d=>d.article),notices,fetcher.failures(),unknown,targeted)
      :{issues:[],blocked:null}
    if(scheduled){
      if(gate.blocked){
        blocked.push(gate.blocked)
        if(!notices.length)notices.push({sourceId:c.sourceId,columnId:c.columnId,kind:'column_failed',severity:'error',message:'采集异常'})
        if (!gate.issues.some(issue => issue.target === 'list')) gate.issues.push({sourceId:c.sourceId,columnId:c.columnId,target:'list',code:gate.blocked})
      }
      repairs.push(...gate.issues)
      for(const n of notices){
        const masked=n.url?maskKey(n.url):undefined
        n.url=undefined
        n.evidence={reason:gate.blocked??gate.issues[0]?.code,identity:masked?.slice(0,12),
          stage:n.evidence?.bodyStatus==='fetch_failed'?'detail':n.kind==='column_failed'?'list':'validation',
          ...(n.evidence?.bodyStatus==='fetch_failed'?{bodyStatus:'fetch_failed'}:{}),
          ...(Number.isInteger(n.evidence?.page)?{page:n.evidence?.page}:{})}
        n.message=gate.blocked?'采集异常，本栏未更新':n.evidence.stage==='validation'?n.message:'暂时性网络失败'
      }
    }
    options.owned?.()
    if (runId !== null) {
      try {
        await transaction(pool, async client => {
          const blocksSupported = decisions.length > 0 && await hasBodyBlocks(client)
          if(scheduled&&gate.issues.some(x=>x.target==='list')){
            const history=await client.query('SELECT 1 FROM v_public_articles WHERE source_id=$1 AND column_id=$2 LIMIT 1',[c.sourceId,c.columnId])
            if(!history.rowCount){gate.blocked='no_history';blocked.push('no_history')}
          }
          if(scheduled&&gate.blocked)decisions.length=0
          const ok:string[]=[]
          for (const record of decisions){
            if(scheduled&&record.article.bodyStatus==='fetch_failed')continue
            await upsertArticle(client,record,blocksSupported)
            if(scheduled&&!record.quarantine.length)ok.push(detailKey(record.article.originalUrl))
          }
          if(scheduled){
            const seen=decisions.map(d=>detailKey(d.article.originalUrl))
            clearedByColumn[columnIndex] += await reconcile(client,c,runId,gate.issues,ok,seen,!gate.blocked&&!targeted&&!gate.issues.some(i=>i.target==='list'),
              options.clock?.()??new Date(),claim)
          }
          await saveDiagnostics(client, runId, [...notices,...excluded])
          options.owned?.()
        })
      } catch (error) {
        if (error instanceof LostLockError) throw error
        options.owned?.()
        gate.blocked='storage';blocked.push('storage')
        decisions.length = 0
        clearedByColumn[columnIndex] = 0
        notices.push({ sourceId: c.sourceId, columnId: c.columnId, severity: 'error', kind: 'column_failed',
          url: scheduled?undefined:c.entryUrl, message: '栏目入库事务失败，未提交本栏数据', evidence: { error: scheduled?'storage':briefError(error) } })
        try {
          await transaction(pool, async client => {
            if(scheduled)await reconcile(client,c,runId,[{sourceId:c.sourceId,columnId:c.columnId,target:'list',code:'storage'}],[],[],false,
              options.clock?.()??new Date(),claim)
            await saveDiagnostics(client, runId, notices)
            options.owned?.()
          })
        }
        catch (error) {
          if (error instanceof LostLockError) throw error
          /* 数据库持续不可用时，诊断和 HTTP 审计仍随 CLI 报告输出。 */
        }
      }
    }
    if(gate.blocked)blockedColumns.push({source:c.sourceId,column:c.columnId,reason:gate.blocked,...(gate.detail?{detail:gate.detail}:{})})
    results.push({ sourceId: c.sourceId, columnId: c.columnId, stats,
      published: decisions.filter(d => !d.quarantine.length).length,
      quarantined: decisions.filter(d => d.quarantine.length&&(!scheduled||d.article.bodyStatus!=='fetch_failed')).length,
      ...(invalid ? { invalid } : {}) })
    exclusions.push(...excluded)
    diagnostics.push(...notices)
    for(const row of fetcher.getAuditLog()){
      if(scheduled)row.url='sha256:'+maskKey(row.url).slice(0,12)
      auditByColumn[columnIndex].push(row)
    }
  }
  const slowSources = new Set(['official-hunan', 'official-jiangxi', 'official-sichuan', 'official-xiongan', 'official-shandong'])
  const groups = groupColumnsByHost(columns).sort((a, b) => {
    const aSlow = a.some(c => slowSources.has(c.sourceId)) ? 1 : 0
    const bSlow = b.some(c => slowSources.has(c.sourceId)) ? 1 : 0
    return bSlow - aSlow || b.length - a.length
  })
  // 慢源与多栏站点先占并发位，消除尾部长尾空转。
  const queue = groups.values()
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (const group of queue) for (const column of group) await collectColumn(column, columns.indexOf(column))
  }))
  const columnOrder = (source: string, column: string) => columns.findIndex(c => c.sourceId === source && c.columnId === column)
  results.sort((a,b) => columnOrder(a.sourceId,a.columnId) - columnOrder(b.sourceId,b.columnId))
  diagnostics.sort((a,b) => columnOrder(a.sourceId,a.columnId) - columnOrder(b.sourceId,b.columnId))
  exclusions.sort((a,b) => columnOrder(a.sourceId,a.columnId) - columnOrder(b.sourceId,b.columnId))
  blockedColumns.sort((a,b) => columnOrder(a.source,a.column) - columnOrder(b.source,b.column))
  repairs.sort((a,b) => columnOrder(a.sourceId,a.columnId) - columnOrder(b.sourceId,b.columnId) || a.target.localeCompare(b.target))
  const audit = auditByColumn.flat()
  const cleared = clearedByColumn.reduce((sum, count) => sum + count, 0)
  const counts = { missing_date: 0, date_conflict: 0, unknown_template: 0, column_failed: 0, parse_error: 0, attachment_rejected: 0 }
  for (const d of diagnostics) counts[d.kind]++
  const coverage=scheduled&&!claim?results.map(r=>({
    sourceId:r.sourceId,columnId:r.columnId,attempted:(r.stats?.detailPagesFetched??0)+(r.stats?.detailSkipped??0)+
      repairs.filter(x=>x.target!=='list'&&x.sourceId===r.sourceId&&x.columnId===r.columnId).length
  })):undefined
  const roundFailedKeys=new Set(repairs.map(r=>[r.sourceId,r.columnId,r.target].join('/')))
  const status=scheduled?await repairStatus(pool,coverage,roundFailedKeys):undefined
  // 单栏补采遇到瞬时失败还有后续机会，只有被判阻断才停止该补采。
  const dead = scheduled ? await settledTargets(pool) : new Set<string>()
  const unreached = new Set(repairs.filter(r => r.target !== 'list' && !dead.has([r.sourceId,r.columnId,r.target].join('/')))
    .map(r => r.sourceId + '/' + r.columnId))
  const systemic = isSystemic(columns, [...blockedColumns.map(c => ({ sourceId: c.source, columnId: c.column })),
    ...(claim ? [] : repairs.filter(r => r.target === 'list')),
    // 有新文却一篇都没取到或都不合格的栏目同样算失败，否则断网或全站改版会被当成“没有新文”照常发布。
    ...(claim ? [] : results.filter(r => !r.published && (rejected(r) || unreached.has(r.sourceId + '/' + r.columnId))))])
  blocked.sort()
  const roundHealthy=blockedColumns.length===0&&repairs.length===0
  const repair=status?{...status,roundHealthy,systemic,excluded:exclusions.length,blockedColumns,cleared,isolated:repairs.length,
    quarantined:results.filter(rejected).map(r=>({source:r.sourceId,column:r.columnId,count:rejected(r)})),
    causes:repairs.map(r=>({...r,target:r.target.slice(0,12)})),blocked:[...new Set(blocked)]}:undefined
  const report = { ...(repair?{repair}:{}),runId, dryRun: options.dryRun, modelCallsEnabled, columns: results, counts, diagnostics, exclusions, 
    http: { blockedBeforeRequest: audit.filter(e => e.blockedAsAttachment && e.status === null).length,
      blockedAtHeaders: audit.filter(e => e.blockedAsAttachment && e.status !== null).length, audit } }
  if (runId !== null) {
    try {
      await pool.query('UPDATE collect_runs SET finished_at=clock_timestamp(),report=$2 WHERE id=$1',
        [runId, JSON.stringify(report)])
    } catch { return { ...report, storageError: '运行报告写入数据库失败' } }
  }
  return report
}

async function main() {
  isModelCallsEnabled()
  const options = parseCollectArgs(process.argv.slice(2))
  const pool = createPool()
  try {
    const report = await collect(options, pool)
    console.log(JSON.stringify(report, null, 2))
    if (report.counts.column_failed || 'storageError' in report) process.exitCode = 1
  } finally { await pool.end() }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    const known = ['没有匹配的启用栏目', '--max-pages 需要正整数', 'M1 要求 MODEL_CALLS_ENABLED=false']
    console.error(JSON.stringify({ modelCallsEnabled: false, error: known.includes(error.message) ? error.message : '采集失败，请检查参数或数据库连接' }))
    process.exitCode = 1
  })
}
