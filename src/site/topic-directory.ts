import { readFile } from 'node:fs/promises'
import type { PublicArticle } from '../contracts/index.js'
import { catalog, field } from './topic-catalog.js'
import { organize } from './topic-tracking.js'
import { hasSensitiveContact } from './ai.js'

import { extendTopics } from './topic-updates.js'
import type { Story } from './topic-story.js'

export async function topicDirectory(articles: PublicArticle[], root = '../', includeDiscovery=true) {
  const versions = JSON.parse(await readFile(new URL('./topic-revisions.json',import.meta.url),'utf8'))
  const stories: Story[] = organize(articles,catalog,versions).map(t=>({...t,field:field(t.id)}))
  if(includeDiscovery)await extendTopics(articles,stories)
  const byArticle = new Map<number,{id:number;title:string}[]>()
  for (const t of stories) for (const doc of t.sources) {
    if (doc.id) byArticle.set(doc.id, [...(byArticle.get(doc.id) ?? []),{id:t.id,title:t.title}])
  }
  if (!stories.length) return {body:'',topics:[],byArticle}
  const topics = stories.map(t=>{
    const connections = new Map<number,number>()
    for (const doc of t.sources) for (const {id} of byArticle.get(doc.id) ?? []) {
      if (id !== t.id) connections.set(id,(connections.get(id) ?? 0)+1)
    }
    const related = [...connections].sort((a,b)=>b[1]-a[1]).map(([id])=>id).slice(0,4)
    return {...t,related}
  })
  const content = JSON.stringify(topics)
  for (const t of topics) {
    const ids=new Set(t.sources.map(d=>d.id))
    if(t.lead?.ids.some(id=>!ids.has(id)) || t.refs?.some(r=>!ids.has(r.from)||!ids.has(r.to)) ||
        t.points?.some(p=>!ids.has(p.id)||hasSensitiveContact(p.text)) || !t.sources.every(doc=>/^https?:\/\//.test(doc.url) && !hasSensitiveContact(doc.title)) ||
        [t.title,t.intro,t.latest,t.lead?.text??'',...t.sections.flatMap(branch=>branch.items.map(i=>i.text))].some(hasSensitiveContact))
      throw Error('需核实联系方式或链接：'+t.id)
  }
  const html = await readFile(new URL('./topic-preview.html',import.meta.url),'utf8')
  const body = html.replace('/*ROOT*/',root).replace('/*TOPICS*/',()=>content.replace(/</g,'\\u003c'))
  return {body,topics,byArticle}
}
