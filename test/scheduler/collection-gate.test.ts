import { describe, expect, it } from 'vitest'
import { classifyColumn, isSystemic } from '../../src/cli/collection-gate.js'
import { sources } from '../../src/sources/whitelist.js'

const column = sources.find(s => s.sourceId === 'official-mohurd')!.columns[0]
const stats = { pagesFetched: 1, listItemsFound: 1, detailPagesFetched: 1 }
const http = { pending: [], oversized: 0, fatal: undefined } as never

describe('采集闸门', () => {
  it('允许可隔离的正文和日期问题继续发布有效文章', () => {
    expect(classifyColumn(column, stats, [{ bodyStatus: 'ok' } as never], [
      { kind: 'unknown_template' } as never, { kind: 'missing_date' } as never,
    ], http, false, false).blocked).toBeNull()
  })

  it('仍阻断结构性解析错误', () => {
    expect(classifyColumn(column, stats, [{ bodyStatus: 'ok' } as never], [
      { kind: 'parse_error' } as never,
    ], http, false, false).blocked).toBe('data')
  })

  it('单栏补采不套用全站系统性比例', () => {
    expect(isSystemic([column], [column])).toBe(false)
  })
})
