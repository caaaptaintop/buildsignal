import type { PublicArticle, SiteDataSnapshot } from '../contracts/index.js'
import { hash } from '../ai/types.js'
import { validateEnrichment } from '../ai/enrich.js'

// Source identity survives numeric ID remapping. Bind the exact body, attachment list and existing decision.
export function reviewIdentity(a: PublicArticle) {
  const d = a.decision
  if (!d || d.tier !== 'L2' || a.bodyStatus !== 'ok' || !a.bodyParagraphs?.length) throw Error('offline_input')
  return hash([a.sourceId, a.columnId, a.originalUrl, a.publishedAt, a.title, a.publisher, a.bodyParagraphs,
    a.attachments.map(f => [f.name, f.url]), d.docType, d.docStage, d.tier, d.tierReason, d.importanceScore,
    d.lowConfidence, d.domainTags, d.coreTracks, d.provider, d.model, d.decidedAt])
}

export interface LocalNote {
  identity: string
  summary: string
  // Zero-based paragraph, UTF-16 start, exclusive end. Only exact body text is eligible.
  spans: [number, number, number][]
  preparedAt: string
}
export const localProvider = 'offline-review'

// Preview only. No file/CLI discovery, database writes, model client or queue integration.
// The trusted digest must come from the caller, never from the imported notes.
export function withLocalNotes(snapshot: SiteDataSnapshot, notes: LocalNote[], expected: string): SiteDataSnapshot {
  if (!snapshot.modelCallsEnabled || !notes.length || hash(notes) !== expected) throw Error('offline_digest')
  const pending = new Map(notes.map(n => [n.identity, n]))
  if (pending.size !== notes.length) throw Error('offline_duplicate')
  const seen = new Set<string>()
  const articles = snapshot.articles.map(a => {
    if (a.bodyStatus !== 'ok' || a.decision?.tier !== 'L2' || !a.bodyParagraphs?.length) return a
    const identity = reviewIdentity(a)
    const note = pending.get(identity)
    if (!note) return a
    if (seen.has(identity)) throw Error('offline_ambiguous')
    seen.add(identity)
    if (a.ai) return a
    const keyPoints = note.spans.map(([n, start, end]) => {
      const p = a.bodyParagraphs![n]
      if (![n,start,end].every(Number.isSafeInteger) || !p || start < 0 || end <= start || end > p.length)
        throw Error('offline_span')
      const quote = p.slice(start, end)
      if (quote.trim() !== quote || /[\uD800-\uDFFF]/u.test(quote)) throw Error('offline_quote')
      return quote
    })
    const checked = validateEnrichment({ ...a, bodyParagraphs: a.bodyParagraphs, attachments: [],
      allowedAttachmentHosts: [], contentHash: identity }, {summary: note.summary, keyPoints})
    return {...a, ai: {...checked, provider: localProvider, model: 'body-extract-v1', enrichedAt: note.preparedAt,
      importanceScore: a.decision.importanceScore, importanceReason: a.decision.tierReason,
      tags: a.decision.domainTags, attachmentUsed: false, attachmentNotes: null}}
  })
  if (seen.size !== notes.length) throw Error('offline_unmatched')
  return {...snapshot, articles}
}
