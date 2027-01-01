import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { PublicArticle, SiteDataSnapshot } from '../../src/contracts/index.js'
import { articleTiers, coreTracks, docStages, docTypes, domainTags } from '../../src/contracts/index.js'
import { sources } from '../../src/sources/whitelist.js'
import { validateAttachment } from '../../src/shared/attachments.js'
import { isAllowedUrl } from '../../src/shared/url.js'

it('标准样例的字段、类型、引用关系、栏目计数、稳定顺序及分页边界', () => {
  const sample: SiteDataSnapshot = JSON.parse(readFileSync(new URL('../fixtures/sample-site-snapshot.json', import.meta.url),'utf8'))
  expect(Object.keys(sample).sort()).toEqual(['articles','generatedAt','modelCallsEnabled','schemaVersion','siteBaseUrl','sources'])
  expect(sample).toMatchObject({ schemaVersion:1, modelCallsEnabled:true, siteBaseUrl:'https://buildsignal.capx-ai.com' })
  expect(new Date(sample.generatedAt).toISOString()).toBe(sample.generatedAt)
  const knownSources = new Set(sources.map(s=>s.sourceId))
  expect(sample.sources.length).toBeGreaterThanOrEqual(12)
  expect(sample.sources.every(s=>knownSources.has(s.sourceId))).toBe(true)
  const fields: (keyof PublicArticle)[] = ['id','sourceId','sourceName','sourceShortName','columnId','columnName','title','publisher',
    'originalUrl','publishedAt','collectedAt','excerptParagraphs','bodyStatus','attachments']
  const rows = sample.articles
  expect(rows.length).toBeGreaterThanOrEqual(30)
  expect(new Set(rows.flatMap(a => a.decision ? [a.decision.tier] : []))).toEqual(new Set(articleTiers))
  expect(new Set(rows.map(a=>a.id)).size).toBe(rows.length)
  for (const s of sample.sources) {
    const ref = sources.find(x=>x.sourceId===s.sourceId)!
    expect(s).toMatchObject({ name:ref.name, shortName:ref.shortName, homeUrl:ref.homeUrl })
    expect(s.columns.map(c=>c.columnId).sort()).toEqual(ref.columns.filter(c=>c.enabled).map(c=>c.columnId).sort())
    for (const c of s.columns) {
      const expected = ref.columns.find(col=>col.columnId===c.columnId)!
      const items = rows.filter(a=>a.sourceId===s.sourceId && a.columnId===c.columnId)
      expect(c).toEqual({ columnId:expected.columnId, name:expected.name, entryUrl:expected.entryUrl, articleCount:items.length })
      expect(items.length).toBeGreaterThan(0)
    }
  }
  for (const a of rows) {
    const s = sources.find(s=>s.sourceId===a.sourceId)!
    const { bodyParagraphs, decision, ai, ...required } = a
    expect(Object.keys(required).sort()).toEqual([...fields].sort())
    if (bodyParagraphs !== undefined) {
      expect(bodyParagraphs.every(p => typeof p === 'string' && p.length > 0)).toBe(true)
    }
    if (decision) {
      expect(docTypes).toContain(decision.docType)
      expect(docStages).toContain(decision.docStage)
      expect(articleTiers).toContain(decision.tier)
      expect(decision.domainTags.every(tag => domainTags.includes(tag))).toBe(true)
      expect(decision.coreTracks.every(track => coreTracks.includes(track) && decision.domainTags.includes(track))).toBe(true)
      if (ai) expect(decision.tier).toBe('L2')
    }
    expect(Number.isSafeInteger(a.id)).toBe(true)
    expect(a).toMatchObject({ sourceName:s.name, sourceShortName:s.shortName, columnName:s.columns.find(c=>c.columnId===a.columnId)!.name })
    for (const value of [a.title,a.publisher]) expect(value).toEqual(expect.stringMatching(/\S/))
    expect(isAllowedUrl(a.originalUrl,s.allowedHosts)).toBe(true)
    expect(a.publishedAt).toMatch(/^\d{4}-\d\d-\d\d$/)
    expect(new Date(a.collectedAt).toISOString()).toBe(a.collectedAt)
    expect(['ok','media_only']).toContain(a.bodyStatus)
    expect(a.excerptParagraphs.every(p=>typeof p==='string' && p.length>0)).toBe(true)
    if (a.bodyStatus==='ok') expect(a.excerptParagraphs.length).toBeGreaterThan(0)
    for (const link of a.attachments) {
      expect(Object.keys(link).sort()).toEqual(['name','url'])
      expect(link.name.length).toBeGreaterThan(0)
      expect(validateAttachment(link,s.allowedAttachmentHosts)).toBeNull()
    }
  }
  expect(rows.some(a=>a.sourceId==='official-tianjin' && a.bodyStatus==='media_only' && a.excerptParagraphs.length===0)).toBe(true)
  const sorted = [...rows].sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)||b.id-a.id)
  expect(rows).toEqual(sorted)
  expect(rows[9].publishedAt).toBe(rows[10].publishedAt)
  const pages = Array.from({length:Math.ceil(rows.length/10)},(_,i)=>rows.slice(i*10,(i+1)*10))
  expect(pages.flat().map(a=>a.id)).toEqual(sorted.map(a=>a.id))
})
