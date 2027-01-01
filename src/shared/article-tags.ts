import { coreTracks, domainTags, type CoreTrack, type DomainTag, type PublicArticle } from '../contracts/index.js'

export const MAX_ARTICLE_TAGS = 3
const minTagProbability = 0.72
const tagOrder = new Map<string, number>(domainTags.map((tag, index) => [tag, index]))
const core = new Set<string>(coreTracks)

export const isCoreTrack = (tag: DomainTag): tag is CoreTrack => core.has(tag)

function probability(scores: unknown, tag: DomainTag): number | undefined {
  const value = scores && typeof scores === 'object' && Object.hasOwn(scores, tag)
    ? (scores as Record<string, unknown>)[tag] : undefined
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined
}

export function selectArticleTags(tags: readonly string[], domainProbs?: unknown, coreProbs?: unknown): DomainTag[] {
  const unique = [...new Set(tags)].filter((tag): tag is DomainTag => tagOrder.has(tag))
  const scored = unique.flatMap(tag => {
    const prob = probability(domainProbs, tag) ?? (isCoreTrack(tag) ? probability(coreProbs, tag) : undefined)
    return prob === undefined ? [] : [{ tag, prob }]
  })
  if (!scored.length) return unique.slice(0, MAX_ARTICLE_TAGS)
  return scored.filter(({ prob }) => prob >= minTagProbability)
    .sort((a, b) => b.prob - a.prob || Number(isCoreTrack(b.tag)) - Number(isCoreTrack(a.tag))
      || tagOrder.get(a.tag)! - tagOrder.get(b.tag)!)
    .slice(0, MAX_ARTICLE_TAGS).map(({ tag }) => tag)
}

export function normalizeArticleTags(article: PublicArticle, domainProbs?: unknown, coreProbs?: unknown): PublicArticle {
  if (!article.decision) {
    return article.ai ? { ...article, ai: { ...article.ai, tags: selectArticleTags(article.ai.tags) } } : article
  }
  const { domainTagProbs, coreTrackProbs, ...decision } = article.decision
  const tags = selectArticleTags(decision.domainTags, domainProbs ?? domainTagProbs, coreProbs ?? coreTrackProbs)
  return { ...article, decision: { ...decision, domainTags: tags, coreTracks: tags.filter(isCoreTrack) } }
}
