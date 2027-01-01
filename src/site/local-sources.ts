import type {PublicArticle, PublicArticleDecision, SiteDataSnapshot} from '../contracts/index.js'
import {hash} from '../ai/types.js'
import {maskContacts} from '../ai/client.js'
import {validateEnrichment} from '../ai/enrich.js'

// Normalized, separately verified preview inputs only. No private OCR text, receipts or file paths on articles.
export const historyProvider = 'local-history'
export const ocrProvider = 'local-ocr'
export function localLabel(provider?: string) {
  if (provider === 'local-reviewed') return '本地校订 · 历史精读'
  if (provider === historyProvider) return '本机分类 · 正文摘录'
  if (provider === ocrProvider) return '本机校订 · 图片核读'
  return ''
}
export function sourceIdentity(a: PublicArticle) {
  return hash([a.sourceId,a.columnId,a.originalUrl,a.publishedAt,a.publisher,a.title,a.bodyStatus,
    a.bodyParagraphs ?? [],a.excerptParagraphs,a.attachments.map(x=>[x.name,x.url])])
}
export interface LocalSource {
  identity: string
  origin: 'history' | 'ocr'
  decision: PublicArticleDecision
  reading?: {summary: string; keyPoints: string[]}
  evidenceDigest: string
}
export function withLocalSources(snapshot: SiteDataSnapshot, rows: LocalSource[], expected: string) {
  if (!snapshot.modelCallsEnabled || !rows.length || hash(rows)!==expected) throw Error('source_digest')
  // Pin the independently checked projection, including each source identity and the only OCR reading.
  // A new batch needs separate review. Supplying a matching caller digest alone cannot expand this scope.
  const media=rows.filter(x=>x.origin==='ocr')
  if (media.length && hash(media)!=='729340147b0b8e3f2bead60093172e69c1a59c3dea8988d566347ae95a9c155a')
    throw Error('ocr_unverified')
  const reviewed=rows.filter(x=>x.decision.provider==='local-reviewed')
  if (reviewed.length && hash(reviewed)!=='6cf12f78a645f4d4946ee610545031c0a72624f11241f06edfc4b61a0295269e') throw Error('review_set')
  const pending=new Map(rows.map(row=>[row.identity,row]))
  if (pending.size!==rows.length) throw Error('source_duplicate')
  const used=new Set<string>()
  const articles=snapshot.articles.map(a=>{
    const key=sourceIdentity(a), row=pending.get(key)
    if (!row) return a
    if (used.has(key)) throw Error('source_ambiguous')
    used.add(key)
    if (a.decision || a.ai) return a
    const d=row.decision, ocr=row.origin==='ocr'
    if ((!ocr && row.origin!=='history') || !/^[a-f0-9]{64}$/.test(row.evidenceDigest)
      || (ocr ? a.bodyStatus!=='media_only'||a.attachments.length||a.bodyParagraphs?.length||a.excerptParagraphs.length||a.bodyBlocks?.length
              : a.bodyStatus!=='ok'||!a.bodyParagraphs?.length)
      || (ocr ? d.provider!==ocrProvider : ![historyProvider,'local-reviewed'].includes(d.provider)) || d.lowConfidence!==false
      || (d.tier==='L2')!==!!row.reading) throw Error('source_gate')
    if (!row.reading) return {...a,decision:d}
    const {summary,keyPoints}=row.reading
    for (const text of [summary,...keyPoints]) {
      if (maskContacts(text)!==text || /[＠@]|\d{7,}|联系人|联系电话|身份证|https?:|\[隐去\]/i.test(text)) throw Error('source_private')
    }
    if (ocr) {
      // Already checked against retained evidence before pinning. Keep the official media-only body empty.
      return {...a,decision:d,ai:{summary,keyPoints,tags:d.domainTags,importanceScore:d.importanceScore,
        importanceReason:d.tierReason,eventTopicKey:null,attachmentUsed:false,attachmentNotes:null,
        provider:ocrProvider,model:'reviewed-image-v1',enrichedAt:d.decidedAt}}
    }
    const paragraphs=a.bodyParagraphs!
    const checked=validateEnrichment({...a,bodyParagraphs:paragraphs,attachments:[],allowedAttachmentHosts:[],contentHash:key},
      {summary,keyPoints})
    if (d.provider!=='local-reviewed' && ![summary,...keyPoints].every(t=>paragraphs.some(p=>p.includes(t)))) throw Error('source_quote')
    return {...a,decision:d,ai:{...checked,tags:d.domainTags,importanceScore:d.importanceScore,
      importanceReason:d.tierReason,attachmentUsed:false,attachmentNotes:null,provider:d.provider,
      model:d.provider==='local-reviewed'?(d.model==='editorial-v3'?'editorial-review-v3':'editorial-review-v2'):'local-extractive-v2',enrichedAt:d.decidedAt}}
  })
  if (used.size!==rows.length) throw Error('source_unmatched')
  return {...snapshot,articles}
}
