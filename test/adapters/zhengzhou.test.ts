import { describe, expect, it } from 'vitest'
import adapter from '../../src/adapters/zhengzhou.js'
import { sources } from '../../src/sources/whitelist.js'

const column = sources.find(s => s.sourceId === adapter.sourceId)!.columns[0]

describe('郑州城建', () => {
  it('解析裸 ul.news-list a、详情日期和附件', async () => {
    const entry = column.entryUrl
    const detail = new URL('/notice/1.jhtml', entry).href
    const result = await adapter.collectColumn(column, {
      maxPages: 1,
      async fetchHtml(url) {
        return { url, html: url === entry
          ? '<ul class="news-list"><a href="/notice/1.jhtml">政策通知</a></ul>'
          : '<div class="sub-content"><div class="big-title">政策通知</div><div class="small-title">时间：2026-12-20 来源：本站</div></div>' +
            '<div class="news_content_content"><p>正文内容</p></div><div class="news_content_attachments"><a href="/files/a.pdf">附件A.pdf</a></div>' }
      },
      async fetchJson() { throw new Error('unexpected JSON request') },
    })
    expect(result.articles).toHaveLength(1)
    expect(result.articles[0]).toMatchObject({ title: '政策通知', publishedAt: '2026-12-20', publisher: '郑州市城乡建设局' })
    expect(result.articles[0].attachments[0].name).toBe('附件A.pdf')
    expect(result.stats).toMatchObject({ pagesFetched: 1, listItemsFound: 1, detailPagesFetched: 1 })
    expect(detail).toContain('/notice/1.jhtml')
  })
})
