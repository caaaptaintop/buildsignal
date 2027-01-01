import { readFile, writeFile, mkdir } from 'node:fs/promises'
import type { PublicArticle } from '../contracts/index.js'
import { hash } from '../ai/types.js'
import { redactContacts } from './ai.js'

// 近邻仅用于发掘候选主题。政策的引用、修订和废止另按原文判定。
export async function neighbors(articles: PublicArticle[], cache: string) {
  const model = 'qwen3-embedding:8b'
  const records = articles.filter(a => !a.readingLimit).map(a => ({
    id: a.id, title: redactContacts(a.title).replace(/\s+/g, '').slice(0, 100),
  }))
  await mkdir(cache, {recursive: true})
  // 新文章通常排在首页。延续上一批的向量顺序，避免新增一篇就使所有批次缓存失效。
  const orderFile = cache + '/article-order.json'
  const prior: number[] = await readFile(orderFile, 'utf8').then(s => JSON.parse(s)).catch(() => [])
  const positions = new Map(prior.map((id, i) => [id, i]))
  if (prior.length>24) records.sort((a,b) => (positions.get(a.id) ?? prior.length) - (positions.get(b.id) ?? prior.length))
  const vectors: Float32Array[] = []
  for (let i = 0; i < records.length; i += 24) {
    const input = records.slice(i, i + 24).map(a => a.title)
    const file = cache + '/' + hash([model, input])
    let data = await readFile(file).catch(() => undefined)
    if (!data) {
      const res = await fetch('http://127.0.0.1:11434/api/embed', { method: 'POST',
        headers: {'Content-Type':'application/json'}, body: JSON.stringify({model, input}), signal: AbortSignal.timeout(120000) })
      if (!res.ok) throw Error('本地语义模型不可用 ' + res.status)
      const { embeddings } = await res.json() as { embeddings: number[][] }
      if (embeddings.length !== input.length || embeddings.some(v => v.length !== 4096 || !v.every(Number.isFinite))) throw Error('向量异常')
      data = Buffer.from(new Float32Array(embeddings.flat()).buffer)
      await writeFile(file, data)
    }
    if (data.length !== 4096 * 4 * input.length) throw Error('缓存长度异常')
    for (let j = 0; j < input.length; j++) vectors.push(new Float32Array(data.buffer, data.byteOffset+j*4096*4,4096))
  }
  if(records.length>24)await writeFile(orderFile, JSON.stringify(records.map(r=>r.id)))
  const top = records.map(() => [] as {id:number; score:number}[])
  const keep = (i:number, j:number, score:number) => {
    const list = top[i]
    if (list.length >= 6 && list[5].score >= score) return
    list.push({id:records[j].id, score})
    list.sort((a,b)=>b.score-a.score)
    if (list.length>6) list.pop()
  }
  for(let i=0;i<vectors.length;i++) for(let j=0;j<i;j++){
    const a = vectors[i], b = vectors[j]
    let dot = 0
    for(let k=0;k<a.length;k++) dot += a[k]*b[k]
    keep(i,j,dot)
    keep(j,i,dot)
  }
  return Object.fromEntries(records.map(({id},i)=>[id,top[i]]))
}
