import type { L2Candidate } from './cluster.js'
import { grounded } from './enrich.js'
import { AiError, candidateEvidence, dateEvidence, knownIds, object, text } from './types.js'

interface Cluster { id: number; title: string; articleIds: number[] }
export function validBrief(raw: unknown, articles: L2Candidate[], clusters: Cluster[], day?: string) {
  const v = object(raw), allowed = new Set(articles.map(a => a.id))
  const members = new Map(clusters.filter(c => c.articleIds.every(id => allowed.has(id))).map(c => [c.id, c.articleIds]))
  const clusterIds = new Set(members.keys())
  const seen = new Set<number>()
  function stories(value: unknown, max: number, rejectOverlap = false) {
    if (!Array.isArray(value)) throw new AiError('invalid_brief')
    const items = [], titles = new Set<string>()
    for (const item of value) {
      if (!item || typeof item !== 'object') continue
      const row = object(item)
      const rawArticleIds = knownIds(row.articleIds ?? [row.articleId], allowed)
      const rawGroups = knownIds(row.clusterIds ?? [row.clusterId], clusterIds)
      if (rejectOverlap && (rawArticleIds.some(id => seen.has(id))
        || rawGroups.some(id => members.get(id)!.some(articleId => seen.has(articleId))))) continue
      const articleIds = rawArticleIds.filter(id => !seen.has(id))
      const groups = rawGroups.filter(id => members.get(id)!.some(articleId => !seen.has(articleId)))
      if (!articleIds.length && !groups.length) continue
      const references = new Set([...articleIds, ...groups.flatMap(id => members.get(id)!)])
      const evidence = articles.filter(a => references.has(a.id)).map(candidateEvidence)
      const title = grounded(text(row.title, 120), evidence)
      if (titles.has(title)) continue
      titles.add(title)
      items.push({
        title, summary: grounded(text(row.summary, 300), evidence),
        articleIds, clusterIds: groups
      })
      references.forEach(id => seen.add(id))
      if (items.length === max) break
    }
    return items
  }
  const topPicks = stories(v.topPicks, 6)
  if (!topPicks.length) throw new AiError('insufficient_grounded_items')
  const sections = stories(v.sections, 4, true)
  const sourceArticleIds = [...seen].sort((a, b) => a - b)
  const evidence = [...articles.filter(a => seen.has(a.id)).map(candidateEvidence), ...(day ? [dateEvidence(day)] : [])]
  return {
    headline: grounded(text(v.headline, 120), evidence), overview: grounded(text(v.overview, 500), evidence),
    topPicks, sections, sourceArticleIds
  }
}

// Compatibility for legacy consumers. Issue generation belongs to the public build only.
export async function dailyBrief(..._args:unknown[]) {
  return {skipped:true,reason:'local_build'} as const
}
