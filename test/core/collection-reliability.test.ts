import { afterEach, describe, expect, it, vi } from 'vitest'
import { assessArticle } from '../../src/db/articles.js'
import { knownEmptyNotice } from '../../src/db/known-empty.js'
import { classifyColumn } from '../../src/cli/collection-gate.js'
import { groupColumnsByHost, retitled } from '../../src/cli/collect.js'
import { createSafeFetcher, TransportFailure } from '../../src/shared/http.js'
import { sources } from '../../src/sources/whitelist.js'
import type { CandidateArticle } from '../../src/contracts/index.js'

const mohurd = sources.find(s => s.sourceId === 'official-mohurd')!.columns[0]
const tianjin = sources.find(s => s.sourceId === 'official-tianjin')!.columns.find(c => c.columnId === 'notices')!
const http = { pending: [], oversized: 0, fatal: undefined } as never

afterEach(() => vi.unstubAllGlobals())

function emptyNotice(withAttachment = true): CandidateArticle {
  return {
    sourceId: 'official-tianjin', columnId: 'notices', title: '天津市特殊建设工程消防验收及建设工程消防验收备案信息公示（2026.12.14-2026.12.20）',
    publisher: '天津市住房和城乡建设委员会', originalUrl: new URL('202607/t20260722_9999999.html', tianjin.entryUrl).href,
    canonicalUrl: new URL('202607/t20260722_9999999.html', tianjin.entryUrl).href, publishedAt: '2026-12-20',
    dateEvidence: [{ source: 'list_row', raw: '2026-12-20', normalized: '2026-12-20' }],
    excerptParagraphs: [], bodyParagraphs: [], bodyBlocks: [], bodyStatus: 'ok',
    attachments: withAttachment ? [{ name: '公示.pdf', url: new URL('202607/public.pdf', tianjin.entryUrl).href }] : [],
    rawMeta: { emptyNotice: true },
  }
}

describe('采集可靠性判定', () => {
  it('单篇正文异常放行栏目，三篇以上过半才隔离栏目', () => {
    const one = { originalUrl: 'https://www.mohurd.gov.cn/a', bodyStatus: 'ok' }
    expect(classifyColumn(mohurd, { pagesFetched: 1, listItemsFound: 1, detailPagesFetched: 1 }, [one] as never[],
      [{ kind: 'parse_error', url: one.originalUrl, evidence: { bodyStatus: 'ok' } }] as never[], http, false, false).blocked).toBeNull()
    const articles = Array.from({ length: 4 }, (_, i) => ({ originalUrl: `https://www.mohurd.gov.cn/a${i}`, bodyStatus: 'unknown_template' }))
    const notices = articles.slice(0, 3).map(a => ({ kind: 'unknown_template', url: a.originalUrl }))
    expect(classifyColumn(mohurd, { pagesFetched: 1, listItemsFound: 4, detailPagesFetched: 4 }, articles as never[], notices as never[], http, false, false).blocked).toBe('template')
    expect(classifyColumn(mohurd, { pagesFetched: 1, listItemsFound: 4, detailPagesFetched: 0, detailSkipped: 4 }, [], [], http, false, false).blocked).toBeNull()
    expect(classifyColumn(mohurd, { pagesFetched: 1, listItemsFound: 100, detailPagesFetched: 3, detailSkipped: 97 }, articles.slice(0, 3) as never[], notices as never[], http, false, false).blocked).toBe('template')
  })

  it('天津空正文规则允许新公示，缺附件仍拒绝', () => {
    const diagnostics = [{ sourceId: 'official-tianjin' as const, columnId: 'notices', severity: 'warn' as const,
      kind: 'parse_error' as const, message: '原题或正文节选为空' }]
    expect(knownEmptyNotice(emptyNotice(), diagnostics)).toBe(true)
    expect(knownEmptyNotice({ ...emptyNotice(), title: emptyNotice().title.replace('）', ')') }, diagnostics)).toBe(true)
    expect(knownEmptyNotice(emptyNotice(false), diagnostics)).toBe(false)
  })

  it('附件拒绝只保留正文隔离结果', () => {
    const article = { ...emptyNotice(), sourceId: 'official-mohurd', columnId: mohurd.columnId,
      originalUrl: new URL('/a', mohurd.entryUrl).href, canonicalUrl: new URL('/a', mohurd.entryUrl).href,
      title: '正常标题', bodyParagraphs: ['正文'], excerptParagraphs: ['正文'], rawMeta: {} as Record<string, unknown>,
      attachments: [{ name: '附件', url: 'https://other.invalid/a.pdf' }] }
    expect(assessArticle(mohurd, article as CandidateArticle).record?.quarantine).toEqual([])
  })

  it('同主机分组，交集桥接也不会与另一主机并行', () => {
    const groups = groupColumnsByHost([
      { sourceId: '1', allowedHosts: ['a'] }, { sourceId: '2', allowedHosts: ['b'] }, { sourceId: '3', allowedHosts: ['a', 'b'] },
      { sourceId: '4', allowedHosts: ['c'] }, { sourceId: '4', allowedHosts: ['d'] },
    ])
    expect(groups.map(group => group.length).sort()).toEqual([2, 3])
  })

  it('ENOTFOUND 归为可重试传输失败', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new Error('dns'), { cause: { code: 'ENOTFOUND' } }) }))
    const fetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 0 })
    await expect(fetcher.fetchHtml('https://a.gov.cn/a')).rejects.toBeInstanceOf(TransportFailure)
    expect(fetcher.failures().pending).toEqual([{ url: 'https://a.gov.cn/a', code: 'ENOTFOUND' }])
  })

  it('详情死链只隔离该条，不判整栏违规', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404, headers: { 'content-type': 'text/html' } })))
    const fetcher = createSafeFetcher({ allowedHosts: ['www.mohurd.gov.cn'], retries: 0 })
    const dead = 'https://www.mohurd.gov.cn/dead.html'
    await expect(fetcher.fetchHtml(dead)).rejects.toThrow('404')
    const evidence = { url: dead, kind: 'parse_error', evidence: { bodyStatus: 'fetch_failed' } }
    const gate = classifyColumn(mohurd, { pagesFetched: 1, listItemsFound: 2, detailPagesFetched: 1 },
      [{ originalUrl: dead, bodyStatus: 'fetch_failed' }, { originalUrl: dead + '?ok', bodyStatus: 'ok' }] as never[],
      [evidence] as never[], fetcher.failures(), false, false)
    expect(gate).toMatchObject({ blocked: null, issues: [{ code: 'http_404' }] })
  })

  it('翻页探底的 404 不算失败，其他 404 仍记录', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404, headers: { 'content-type': 'text/html' } })))
    const fetcher = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 0 })
    await expect(fetcher.fetchHtml('https://a.gov.cn/index_2.html', { allow404: true })).rejects.toThrow('404')
    expect(fetcher.failures()).toMatchObject({ pending: [], fatal: undefined })
    await expect(fetcher.fetchHtml('https://a.gov.cn/a.html')).rejects.toThrow('404')
    expect(fetcher.failures().pending).toEqual([{ url: 'https://a.gov.cn/a.html', code: 'http_404' }])
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
    const bare = createSafeFetcher({ allowedHosts: ['a.gov.cn'], retries: 0 })
    await expect(bare.fetchHtml('https://a.gov.cn/index_2.html', { allow404: true })).rejects.toThrow('404')
    expect(bare.failures()).toMatchObject({ pending: [], fatal: undefined })
  })

  it('只剩一条死链可抓时仍按单篇处理，不升级为整栏故障', () => {
    const dead = 'https://www.mohurd.gov.cn/dead.html'
    expect(classifyColumn(mohurd, { pagesFetched: 1, listItemsFound: 2, detailPagesFetched: 0, detailSkipped: 1 },
      [{ originalUrl: dead, bodyStatus: 'fetch_failed' }] as never[],
      [{ url: dead, kind: 'parse_error', evidence: { bodyStatus: 'fetch_failed' } }] as never[],
      { pending: [{ url: dead, code: 'http_404' }], oversized: 0, fatal: undefined } as never, false, false))
      .toMatchObject({ blocked: null, issues: [{ code: 'http_404' }] })
  })

  it.each([
    ['关于印发办法的通知', '关于印发办法的通知', false], ['关于印发办法的通知', '关于印发办…', false],
    ['关于印发 办法的通知', undefined, false], ['关于印发办法的通知', '（更正）关于印发办法的通知', true],
    ['关于印发办法的通知', '关于印发办法的通知（修订）', true], ['关于印发办法的通知', '关于印发办法的通知（延期至12月25日）', true],
    ['关于印发办法的通知', '关于印发办法的通知（已废止）', true], ['某厅关于印发办法的通知', '关于印发办法的通知', false],
    ['关于印发办法的通知', '关于修订办法的公告', true],
  ])('列表标题变化才重抓：%s / %s', (saved, listed, expected) => { expect(retitled(saved, listed)).toBe(expected) })

  it('列表有新条目却没有打开任何详情时，不当作“没有新文”', () => {
    const stats = { pagesFetched: 1, listItemsFound: 20, detailPagesFetched: 0 }
    expect(classifyColumn(mohurd, { ...stats, detailSkipped: 20 }, [], [], http, false, false).blocked).toBeNull()
    expect(classifyColumn(mohurd, { ...stats, detailSkipped: 17 }, [], [], http, false, false).blocked).toBe('data')
  })
})
