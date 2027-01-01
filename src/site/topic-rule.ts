import type { PublicArticle } from '../contracts/index.js'

export interface TopicRule {
  id: number
  review?: string
  title: string
  intro: string
  latest: string
  branches: string[]
  match(a: PublicArticle, title: string, body: string): string | string[] | undefined
  table?: { columns: string[]; rows: string[][] }
}
