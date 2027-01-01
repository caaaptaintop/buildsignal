export type SourceId = 'official-mohurd' | 'official-shanghai' | 'official-jiangsu'
  | 'official-beijing' | 'official-tianjin' | 'official-shenzhen'
  | 'official-guangdong' | 'official-chongqing' | 'official-henan'
  | 'official-shanxi' | 'official-suzhou' | 'official-anhui'
  | 'official-neimenggu' | 'official-liaoning' | 'official-jilin' | 'official-heilongjiang'
  | 'official-fujian' | 'official-hainan' | 'official-guizhou' | 'official-yunnan'
  | 'official-xizang' | 'official-shaanxi' | 'official-ningxia' | 'official-xinjiang'
  | 'official-shenyang' | 'official-nanjing' | 'official-xiamen' | 'official-qingdao'
  | 'official-zhengzhou' | 'official-wuhan' | 'official-wuhan-housing' | 'official-changsha'
  | 'official-guangzhou' | 'official-foshan' | 'official-xian' | 'official-urumqi'
  | 'official-zhejiang' | 'official-wenzhou' | 'official-jiaxing' | 'official-taizhou'
  | 'official-hubei' | 'official-xiongan' | 'official-baoding' | 'official-harbin'
  | 'official-hebei' | 'official-shandong' | 'official-sichuan'
  | 'official-guangxi' | 'official-jiangxi' | 'official-hunan'

export interface ColumnDefinition {
  sourceId: SourceId
  columnId: string
  name: string
  entryUrl: string
  allowedHosts: string[]
  allowedAttachmentHosts: string[]
  listEndpoint?: string
  allowedExactPostUrls?: string[]
  enabled: boolean
  allowTwoDigitYear?: boolean
  notes?: string
}

export interface SourceDefinition {
  sourceId: SourceId
  name: string
  shortName: string
  homeUrl: string
  allowedHosts: string[]
  allowedAttachmentHosts: string[]
  columns: ColumnDefinition[]
}

export interface AttachmentLink { name: string; url: string }

export interface DateEvidence {
  source: 'detail_meta' | 'detail_body' | 'list_row' | 'url_path'
  raw: string
  normalized: string | null
  twoDigitYearExpanded?: boolean
}

export type BodyStatus = 'ok' | 'media_only' | 'unknown_template' | 'fetch_failed'

export const docTypes = ['政策法规', '标准规范', '项目与试点', '监管与许可', '行业动态', '公共服务'] as const
export type DocType = (typeof docTypes)[number]

export const docStages = ['征求意见', '官方解读', '常规发布'] as const
export type DocStage = (typeof docStages)[number]

export const coreTracks = [
  '智能建造', '智慧建筑', '绿色建筑', '建筑工业化',
  '好房子', '建筑科技项目', 'BIM与数字住建', '城市更新',
] as const
export type CoreTrack = (typeof coreTracks)[number]

export const generalDomains = [
  '住房保障', '房地产管理', '市政公用',
  '质量安全', '工程招投标', '建筑市场与资质',
] as const
export type GeneralDomain = (typeof generalDomains)[number]

export const domainTags = [...coreTracks, ...generalDomains] as const
export type DomainTag = (typeof domainTags)[number]

export const articleTiers = ['L0', 'L1', 'L2'] as const
export type ArticleTier = (typeof articleTiers)[number]

export type ParagraphRole = 'salutation' | 'body' | 'attachment_list' | 'signature' | 'date'

export interface BodyTableCell {
  text: string
  header?: boolean
  colspan?: number
  rowspan?: number
  align?: 'left' | 'center' | 'right'
}

export type BodyBlock =
  | { type: 'heading'; level: 2 | 3 | 4; text: string }
  | { type: 'paragraph'; role: ParagraphRole; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'blockquote'; paragraphs: string[] }
  | { type: 'table'; caption?: string; rows: { cells: BodyTableCell[] }[] }

export interface CandidateArticle {
  sourceId: SourceId
  columnId: string
  title: string
  publisher: string
  originalUrl: string
  canonicalUrl?: string
  publishedAt: string | null
  dateEvidence: DateEvidence[]
  dateConflict?: { listDate: string; detailDate: string } | null
  excerptParagraphs: string[]
  bodyParagraphs?: string[]
  bodyBlocks?: BodyBlock[]
  bodyStatus: BodyStatus
  attachments: AttachmentLink[]
  rawMeta?: Record<string, unknown>
}

export interface ColumnDiagnostic {
  sourceId: SourceId
  columnId: string
  severity: 'info' | 'warn' | 'error'
  kind: 'missing_date' | 'date_conflict' | 'parse_error' | 'unknown_template' | 'column_failed' | 'attachment_rejected'
  url?: string
  message: string
  evidence?: Record<string, unknown>
}

export interface FetchOptions {
  detailUrl?: string // identity only, never used as a request destination
  list?: boolean
  allow404?: boolean // 翻页探底：404 表示没有这一页，不算抓取失败
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string | URLSearchParams
  signal?: AbortSignal
}
export interface FetchedDocument { url: string; html: string }
export interface FetchedJson<T = unknown> { url: string; data: T }

export interface AdapterContext {
  wantDetail?: (url: string, title?: string) => boolean
  fetchHtml: (url: string, options?: FetchOptions) => Promise<FetchedDocument>
  fetchJson: <T = unknown>(url: string, options?: FetchOptions) => Promise<FetchedJson<T>>
  maxPages: number
  signal?: AbortSignal
}

export interface AdapterColumnResult {
  sourceId: SourceId
  columnId: string
  articles: CandidateArticle[]
  diagnostics: ColumnDiagnostic[]
  stats: { pagesFetched: number; listItemsFound: number; detailPagesFetched: number; detailSkipped?: number }
}

export interface SourceAdapter {
  sourceId: SourceId
  collectColumn: (column: ColumnDefinition, ctx: AdapterContext) => Promise<AdapterColumnResult>
}

export interface PublicArticleDecision {
  docType: DocType
  docStage: DocStage
  coreTracks: CoreTrack[]
  domainTags: DomainTag[]
  domainTagProbs?: Partial<Record<DomainTag, number>>
  coreTrackProbs?: Partial<Record<CoreTrack, number>>
  importanceScore: number
  tier: ArticleTier
  tierReason: string
  lowConfidence: boolean
  provider: string
  model: string
  decidedAt: string
}

export interface PublicArticleAi {
  summary: string
  keyPoints: string[]
  tags: string[]
  importanceScore: number
  importanceReason: string
  eventTopicKey: string | null
  attachmentUsed?: boolean
  attachmentNotes?: string | null
  provider: string
  model: string
  enrichedAt: string
}

export interface PublicArticle {
  id: number
  sourceId: SourceId
  sourceName: string
  sourceShortName: string
  columnId: string
  columnName: string
  title: string
  publisher: string
  originalUrl: string
  publishedAt: string
  firstSeenDay?: string
  collectedAt: string
  excerptParagraphs: string[]
  bodyParagraphs?: string[]
  bodyBlocks?: BodyBlock[]
  bodyStatus: 'ok' | 'media_only'
  attachments: AttachmentLink[]
  readingLimit?: 'image'|'personal'|'roster'|'lottery'|'title_only'
  attachmentUnavailable?: boolean
  officialClassification?: {docType:DocType;domainTags:DomainTag[]}
  decision?: PublicArticleDecision
  ai?: PublicArticleAi
}

export interface PublicEventCluster {
  id: number
  title: string
  summary: string
  tags: string[]
  importanceScore: number
  sourceCount: number
  articleCount: number
  latestPublishedAt: string
  members: { articleId: number; role: string }[]
}

export interface PublicBriefStory {
  title: string
  summary: string
  articleIds: number[]
  clusterIds: number[]
}

export interface PublicDailyBrief {
  briefDate: string
  generatedAt?: string
  headline: string
  overview: string
  topPicks: PublicBriefStory[]
  sections: PublicBriefStory[]
  sourceArticleIds: number[]
}

export type SiteDataSnapshot = {
  schemaVersion: 1
  generatedAt: string
  siteBaseUrl: string
  sources: Array<{
    sourceId: SourceId
    name: string
    shortName: string
    homeUrl: string
    columns: Array<{ columnId: string; name: string; entryUrl: string; articleCount: number }>
  }>
  articles: PublicArticle[]
  clusters?: PublicEventCluster[]
  dailyBriefs?: PublicDailyBrief[]
} & ({ modelCallsEnabled: false } | { modelCallsEnabled: true })
