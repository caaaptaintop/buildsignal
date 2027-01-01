import { expect, it } from 'vitest'
import xiongan from '../../src/adapters/xiongan.js'
import { sources } from '../../src/sources/whitelist.js'
import type { ColumnDefinition } from '../../src/contracts/index.js'

it('其他部门占满最新 18 条时，仍能取到靠后的住建通知', async () => {
  const source = sources.find(s => s.sourceId === 'official-xiongan')!
  const column = { ...source.columns.find(c => c.columnId === 'notices')!, sourceId: source.sourceId } as ColumnDefinition
  const id = (n: number) => n.toString(16).padStart(32, '0')
  const item = (n: number, sourceText: string) => ({ publishUrl: `/20261201/${id(n)}/c.html`, showTitle: '通知' + n, publishTime: '2026-12-01 10:00:00', sourceText })
  const datasource = [...Array.from({ length: 18 }, (_, i) => item(i, '雄安新区党群工作部')),
    item(100, '雄安新区住房管理中心')]
  const result = await xiongan.collectColumn(column, {
    maxPages: 1,
    fetchJson: async () => ({ data: { datasource } }),
    fetchHtml: async (url: string) => ({ url, html: url === column.entryUrl
      ? `<div class="page-list" data="datasource:${id(1)}"></div>`
      : '<span id="source">雄安新区住房管理中心</span><span class="h-time">2026-12-01</span><div id="detailContent"><p>现将有关事项通知如下，请遵照执行。</p></div>' }),
  } as never)
  expect(result.stats).toMatchObject({ pagesFetched: 1, listItemsFound: 1 })
  expect(result.articles).toHaveLength(1)
}, 20_000)
