import type { PublicArticle } from '../contracts/index.js'
import { hash } from '../ai/types.js'
import { documentNumbers } from '../shared/event-groups.js'
import { cleanAiText, hasSensitiveContact, redactContacts } from './ai.js'
import { eventRole, eventText } from './event-links.js'
import { sourceIdentity } from './local-sources.js'
import { coverage } from './reviewed-topics.js'
import type { TopicRule } from './topic-rule.js'

const editorial = new Map<string, { section: string; headline: string; text: string; role: string; date?: string }[]>()
for (const topic of coverage) for (const section of topic.sections) for (const item of section.items) {
  const key = topic.name+':'+item.revision
  if (item.revision) editorial.set(key, [...(editorial.get(key) ?? []), {section: section.title, ...item}])
}

function describe(a: PublicArticle) {
  const text = cleanAiText(eventText(a))
  return /附件未|正文仅|未获取|详见|原文未|官网未|无法|仅含|本次提取|未取得|未提供|^各|^按照|^为进一步|^现将|^根据|^（[0-9]+）|^相关解读/.test(text)
    || hasSensitiveContact(text) ? '' : text
}

export function organize(articles: PublicArticle[], rules: TopicRule[], versions: Record<number,string> = {}) {
  const rows = articles.filter(a => !a.readingLimit && /^https?:\/\//.test(a.originalUrl)).map(a => ({
    a, body: (a.bodyParagraphs?.length ? a.bodyParagraphs : a.excerptParagraphs).join('\n'), key: sourceIdentity(a),
  })).sort((x,y) => x.a.publishedAt.localeCompare(y.a.publishedAt) || x.a.id-y.a.id)
  return rules.flatMap(rule => {
    const branches = new Map<string, string[]>(rule.branches.map(b => [b, []]))
    const docs = new Map<string, { id: number; source: string; title: string; date: string; url: string; numbers: string[] }>()
    const nodes = new Map<string, { id:number; date:string; title:string; role:string; text:string }>()
    const revisions = new Set<string>()
    const articlesByUrl = new Set<string>()
    function add(branch: string, node: {id:number; date:string; title:string; role:string; text:string}) {
      const key = node.id + ':' + node.date + ':' + branch
      if (!branches.has(branch)) branches.set(branch, [])
      if (!nodes.has(key)) branches.get(branch)!.push(key)
      nodes.set(key,node)
    }
    const old = coverage.find(c => c.name === rule.review)
    for (const {a, body, key} of rows) {
      const match = rule.match(a, a.title.replace(/\s+/g,' '), body)
      const reviewed = old && editorial.get(old.name+':'+key)
      if ((!match && !reviewed) || articlesByUrl.has(a.originalUrl)) continue
      articlesByUrl.add(a.originalUrl)
      revisions.add(key)
      const title = redactContacts(a.title).replace(/\s+/g,' ')
      docs.set(String(a.id), {id:a.id, date:a.publishedAt, title, source:a.sourceShortName, url:a.originalUrl,
        numbers:[...new Set(documentNumbers(title+'\n'+body))]})
      const labels = Array.isArray(match) ? match : match ? [match] : []
      if (reviewed) for (const item of reviewed) {
        add(reviewed.length > 1 || !labels.length ? item.section : labels[0],
          { id:a.id, date:item.date ?? a.publishedAt, title:item.headline, text:item.text, role:item.role })
      }
      else for (const label of labels) {
        const role = eventRole(a)
        add(label, {id:a.id, date:a.publishedAt, title: title.replace(/^[^《》]{2,32}(?:建设局|建设厅|建设委员会|住建局|住建厅|建委|保障署)关于(?=.{9})/,'').replace(/^关于(?=.{10})/,''),
          role:role === '关联发布' ? '' : role, text:describe(a)})
      }
    }
    if (docs.size < 2) return []
    const revision = hash([...revisions].sort())
    const verified = versions[rule.id] === revision
    const sources = [...docs.values()]
    const latest = sources.at(-1)!
    if (old && old.sections.some(section => section.items.some(item => item.revision && revisions.has(item.revision)))) {
      for (const section of old.sections) for (const item of section.items) if (item.revision === undefined && !articlesByUrl.has(item.url)) {
        docs.set('0', {id:0, date:item.date, title:item.original, source:item.source, url:item.url, numbers:documentNumbers(item.text)})
        const first = [...branches].find(([,ids])=>ids.length)?.[0]
        add(first && /国家|政策依据|改革起点|上位/.test(first) ? first : '国家政策', {id:0, date:item.date, title:item.headline, text:item.text, role:item.role})
      }
    }
    const sections = [...branches].filter(([,ids])=>ids.length).map(([name,ids])=>({
      name, items:ids.map(key=>nodes.get(key)!).sort((a,b)=>a.date.localeCompare(b.date) || Number(/解读/.test(a.role))-Number(/解读/.test(b.role))),
    })).sort((x,y)=>Number(y.items[0].id===0)-Number(x.items[0].id===0))
    return [{id:rule.id, title:rule.title, revision, verified, date:latest.date, intro:verified ? rule.intro : '',
      latest:verified ? rule.latest : latest.source+' · '+latest.title, table:verified ? rule.table : undefined,
      sources:[...docs.values()].sort((x,y)=>y.date.localeCompare(x.date)), sections}]
  })
}
