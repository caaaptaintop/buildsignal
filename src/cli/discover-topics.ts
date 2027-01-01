import { writeFile } from 'node:fs/promises'
import { createPool } from '../db/pool.js'
import { exportPublicSiteSnapshot } from '../db/snapshot.js'
import { catalog } from '../site/topic-catalog.js'
import { organize } from '../site/topic-tracking.js'
import { neighbors } from '../site/topic-neighbors.js'

const pool = createPool()
const snapshot = await exportPublicSiteSnapshot(pool,{includeSavedAi:true}).finally(()=>pool.end())
const cache = 'var/topic-cache'
const hits = await neighbors(snapshot.articles,cache)
const members = new Map<number,number[]>()
for (const t of organize(snapshot.articles,catalog)) for (const d of t.sources) {
  if (d.id) members.set(d.id,[...members.get(d.id) ?? [],t.id])
}

// 只输出线索与站内编号，候选关系不进入预览。
const candidates = []
for (const [key,near] of Object.entries(hits)) {
  const id = Number(key)
  if (members.has(id)) continue
  const votes = new Map<number,number>()
  for (const h of near) for (const t of members.get(h.id) ?? []) votes.set(t,(votes.get(t) ?? 0)+1)
  const topics = [...votes].filter(([,count])=>count>=2).sort((a,b)=>b[1]-a[1])
  const peers = near.filter(h=>!members.has(h.id) && h.score>=0.82 && hits[h.id].some(x=>x.id===id))
  if (topics.length || peers.length>=3) candidates.push({id,topics,peers})
}
await writeFile(cache+'/neighbors.json',JSON.stringify(hits))
await writeFile(cache+'/candidates.json',JSON.stringify(candidates))
console.log({indexed:Object.keys(hits).length,candidates:candidates.length})
