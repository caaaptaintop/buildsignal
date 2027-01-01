import { createHash } from 'node:crypto'
import {
  articleTiers,
  coreTracks,
  docStages,
  docTypes,
  domainTags,
  generalDomains,
  type ArticleTier,
  type CoreTrack,
  type DocStage,
  type DocType,
  type DomainTag,
  type GeneralDomain,
  type PublicArticleDecision,
  type SourceId,
} from '../contracts/index.js'

export {
  articleTiers,
  coreTracks,
  docStages,
  docTypes,
  domainTags,
  generalDomains,
  type ArticleTier,
  type CoreTrack,
  type DocStage,
  type DocType,
  type DomainTag,
  type GeneralDomain,
  type PublicArticleDecision,
}

export type Task = 'decide_article' | 'enrich_article' | 'cluster_events' | 'daily_brief'
export type Provider = 'gemini' | 'openai' | 'deepseek'
export const promptVersion = 'm3-1'
export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const beijingDay = (date = new Date()) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date)

export class AiError extends Error {
  constructor(readonly code: string, readonly detail?: string) { super(code) }
}

export function isProviderLimit(error: unknown) {
  return error instanceof AiError && ['http_402', 'http_403', 'http_429'].includes(error.code)
}
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AiError('invalid_output')
  return value as Record<string, unknown>
}
export function text(value: unknown, limit = 300): string {
  if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > limit) throw new AiError('invalid_output')
  return value.trim()
}
export function score(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) throw new AiError('invalid_score')
  return value
}
export function knownIds(value: unknown, allowed: ReadonlySet<number>): number[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is number => typeof id === 'number' && allowed.has(id)))] : []
}
export function limit(value: unknown, fallback: number) {
  if (value === undefined) return fallback
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new AiError('invalid_limit')
  return Number(value)
}

export interface ArticleInput {
  id: number
  title: string
  column: string
  publishedAt: string
  paragraphs: string[]
  attachmentNames: string[]
  contentHash: string
}
export interface Candidate {
  id: number
  source: string
  date: string
  title: string
  summary: string
  tags: DomainTag[]
  score: number
  topic: string | null
  citedTitles?: string[]
}
export interface DecisionInput extends ArticleInput {
  sourceId?: SourceId
  publisher?: string
  bodyParagraphs?: string[]
}
export interface ArticleDecision {
  docType: DocType
  docStage: DocStage
  coreTracks: CoreTrack[]
  domainTags: DomainTag[]
  coreTrackProbs: Partial<Record<CoreTrack, number>>
  domainTagProbs: Partial<Record<DomainTag, number>>
  docTypeConfidence: number
  routineNoiseProb: number
  routineNoiseConfidence: number
  valueLevelExpected: number
  importanceScore: number
  minConfidence: number
  lowConfidence: boolean
  tier: ArticleTier
  tierReason: string
}
export interface Enrichment {
  summary: string
  keyPoints: string[]
  tags: DomainTag[]
  importanceScore: number
  importanceReason: string
  eventTopicKey: string | null
  attachmentUsed?: boolean
  attachmentNotes?: string | null
}
export const candidateFields = `a.id, a.source_id AS source, to_char(a.published_at,'YYYY-MM-DD') AS date,
  a.title,e.summary,e.tags,e.importance_score AS score,e.event_topic_key AS topic`

export function dateEvidence(day: string) {
  const [year,month,date] = day.split('-')
  return [day, year + '年' + Number(month) + '月' + Number(date) + '日',year + '年' + month + '月' + date + '日'].join(' ')
}
export function candidateEvidence(article: Candidate) {
  return [article.title, article.summary, dateEvidence(article.date), ...(article.citedTitles ?? [])].join(' ')
}
