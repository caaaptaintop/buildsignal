import type { PublicArticle as Article } from '../contracts/index.js'
import type { organize } from './topic-tracking.js'
import { redactContacts } from './ai.js'

export type Point = { id: number; date: string; area: string; role: string; text: string; excerpt: boolean }
export type Reference = { from: number; to: number; action: string }
export type Story = ReturnType<typeof organize>[number] & {
  field: string
  rank?: number
  added?: number[]
  refs?: Reference[]
  points?: Point[]
  showCurrent?: boolean
  lead?: { text: string; ids: number[] }
  national?: boolean
}
export type Candidate = {
  key: string
  g: Article[]
  mergeAs?: [RegExp | null, number, string]
  anchor?: Article
  refs: Reference[]
}

export const safe = (s: string) => redactContacts(s).replace(/\s+/g, '')
export const title = (a: Article) => safe(a.title)
export const area = (a: Article) => a.sourceShortName.replace(/住建|住更|城建/g, '') || a.sourceShortName
export const score = (a: Article) => a.decision?.importanceScore ?? a.ai?.importanceScore ?? 0
export const central = (a: Article) => a.sourceId === 'official-mohurd'
