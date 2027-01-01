import { describe, expect, it } from 'vitest'
import shanghai from '../../src/adapters/shanghai.js'
import yunnan from '../../src/adapters/yunnan.js'
import jiangsu from '../../src/adapters/jiangsu.js'
import shenzhen from '../../src/adapters/shenzhen.js'
import type { SourceAdapter } from '../../src/contracts/index.js'
import { assessArticle } from '../../src/db/articles.js'
import { sources } from '../../src/sources/whitelist.js'

const shRow = (href: string, date = '2025-12-01') => `<li><a href="${href}">列表原题</a>
  <p class="clearfix"><span class="col-sm-3">发布日期：${date}</span></p></li>`
const shList = (...rows: string[]) => `<ul class="zzwj-list">${rows.join('')}</ul>`
const jsRow = (href: string, parity: string) => `<tr class="tr_main_value_${parity}"><td>编号</td>
  <td><a class="bt_link" title="江苏列表完整标题" href="${href}">江苏列表…</a></td><td>2025-11-04</td></tr>`
const jsList = (...rows: string[]) => `<table class="xlt_table0">${rows.join('')}</table>`
const szRow = (href: string, date: string) => `<li><a href="${href}" title="深圳通知">深圳…</a><span>${date}</span></li>`
const szList = (rows: string, next?: string) => `<ul class="ftdt-list">${rows}</ul>${next ? `<a class="next" href="${next}">下一页</a>` : ''}`

async function run(adapter: SourceAdapter, pages: Record<string, string | Error>, maxPages = 5) {
  const column = sources.find(s => s.sourceId === adapter.sourceId)!.columns[0]
  const abs = (href: string) => new URL(href, column.entryUrl).href
  const fixtures = new Map(Object.entries(pages).map(([url, value]) => [abs(url), value]))
  const requests: string[] = []
  let active = 0, peak = 0
  const result = await adapter.collectColumn(column, { maxPages,
    async fetchHtml(url) {
      requests.push(url)
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setImmediate(resolve))
      active--
      const value = fixtures.get(url)
      if (value instanceof Error) throw value
      if (value === undefined) throw new Error('意外请求')
      return { url, html: value }
    },
    async fetchJson() { throw new Error('此栏目只提供 HTML') },
  })
  expect(requests.filter(url => !fixtures.has(url))).toEqual([])
  return { ...result, requests, peak, abs, column }
}

describe('上海主动公开文件', () => {
  it('跨栏目取原题、来源、元日期，正文与两个侧栏按钮按直链去重', async () => {
    const path = '/jsgl/20251201/doc.html'
    const file = '/cmsres/doc.pdf'
    const r = await run(shanghai, { '': shList(shRow(path)), 'index_2.html': shList(shRow(path + '#top')),
      [path]: `<meta name="ArticleTitle" content="建设管理"><meta name="PubDate" content="2025-12-01">
        <h2 id="ivs_title">关于发布名单的通知 <small id="ivs_date">( 2025-12-01 )</small></h2>
        <table><tr><td>发文机关：</td><td>上海市某委员会</td></tr></table>
        <a class="Gover-file0301" title="定稿正文.pdf" href="${file}"></a>
        <div id="ivs_content" class="Article_content"><p>第一段。</p><p>2025年11月27日</p>
        <a id="attach0" href="${file}">第三批名单.pdf</a></div>
        <a class="download0301" href="${file}">下载</a><a class="download0301" href="/cmsres/side.doc" title="说明.doc"></a>
        <footer><a href="/footer.pdf">其他文件</a></footer>` })
    expect(r.requests).toEqual(['', 'index_2.html', path].map(r.abs))
    expect(r.stats).toEqual({ pagesFetched: 2, listItemsFound: 1, detailPagesFetched: 1 })
    expect(r.articles[0]).toMatchObject({ title: '关于发布名单的通知', originalUrl: r.abs(path),
      publisher: '上海市某委员会', publishedAt: '2025-12-01', dateConflict: null, bodyStatus: 'ok',
      dateEvidence: [{ source: 'detail_meta', raw: '2025-12-01' }, { source: 'list_row', raw: '发布日期：2025-12-01' }],
      excerptParagraphs: ['第一段。', '2025年11月27日', '第三批名单.pdf'],
      attachments: [{ name: '第三批名单.pdf', url: r.abs(file) }, { name: '说明.doc', url: r.abs('/cmsres/side.doc') }] })
  })

  it('按 index_n 翻页，末页 404 正常停止，保留纯图和未知模板', async () => {
    const r = await run(shanghai, { '': shList(shRow('/a.html')), 'index_2.html': shList(shRow('/b.html')),
      'index_3.html': new Error('官网 HTTP 404'), '/a.html': '<div id="ivs_content"><img src="poster.png"></div>',
      '/b.html': '<meta name="ArticleTitle" content="建设管理"><nav>站点导航</nav>' })
    expect(r.diagnostics).toEqual([])
    expect(r.stats).toEqual({ pagesFetched: 2, listItemsFound: 2, detailPagesFetched: 2 })
    expect(r.articles.map(a => [a.title, a.bodyStatus, a.excerptParagraphs])).toEqual([
      ['列表原题', 'media_only', []], ['列表原题', 'unknown_template', []],
    ])
    expect(r.articles[0].publisher).toBe('上海市住房和城乡建设管理委员会')
    expect(assessArticle(r.column, r.articles[1]).diagnostics.map(d => d.kind)).toEqual(['unknown_template'])
  })

  it('首页 404 记录栏目失败', async () => {
    const r = await run(shanghai, { '': new Error('官网 HTTP 404') })
    expect(r.diagnostics).toMatchObject([{ kind: 'column_failed', evidence: { page: 1 } }])
    expect(r.articles).toEqual([])
  })
})

describe('江苏政府信息公开', () => {
  const origin = 'https://jsszfhcxjst.jiangsu.gov.cn'
  const p2 = '?area=014000052&currpage=2'
  it('保留 area，升级同主机 HTTP，详情去重，附件保留 filename 与 classid', async () => {
    const download = '/module/download/downfile.jsp?classid=0&filename=summary.xlsx'
    const r = await run(jiangsu, { '': jsList(jsRow('http://jsszfhcxjst.jiangsu.gov.cn/art/a.html', 'odd')),
      [p2]: jsList(jsRow('/art/a.html#top', 'odd'), jsRow('/art/b.html', 'even')),
      '/art/a.html': `<meta name="PubDate" content="2025-11-04 18:30"><table><tr>
        <td><p>发布机构：</p></td><td>江苏省某中心</td></tr></table>
        <div id="zoom" class="main_wzy"><p>查验通过。</p>
        <a href="${download}">附件：查验汇总表.xlsx</a></div>
        <div class="attachment"><a href="/module/download/downfile.jsp?filename=清单.xlsx">下载</a></div>`,
      '/art/b.html': '<div id="zoom">第二页正文</div>' }, 2)
    expect(r.requests).toEqual(['', p2, '/art/a.html', '/art/b.html'].map(r.abs))
    expect(r.articles[0]).toMatchObject({ title: '江苏列表完整标题', originalUrl: origin + '/art/a.html',
      canonicalUrl: origin + '/art/a.html', publisher: '江苏省某中心', publishedAt: '2025-11-04',
      dateEvidence: [{ source: 'detail_meta' }, { source: 'list_row', raw: '2025-11-04' }],
      attachments: [{ name: '附件：查验汇总表.xlsx', url: origin + download },
        { name: '清单.xlsx', url: r.abs('/module/download/downfile.jsp?filename=清单.xlsx') }] })
    expect(r.articles[1]).toMatchObject({ bodyStatus: 'ok', publisher: '江苏省住房和城乡建设厅' })
  })

  it.each(['空页', '重复页'])('%s停止，附件型或站外行不发请求', async end => {
    const opaqueDownload = jsRow('/binary/123', 'odd').replace('<a ', '<a download ')
    const list = jsList(jsRow('/art/a.html', 'odd'), jsRow('/x.pdf', 'even'), opaqueDownload, jsRow('https://other.example/b.html', 'odd'))
    const r = await run(jiangsu, { '': list, [p2]: end === '空页' ? jsList() : list, '/art/a.html': '<div id="zoom">正文</div>' })
    expect(r.requests).toEqual(['', p2, '/art/a.html'].map(r.abs))
    expect(r.stats.pagesFetched).toBe(2)
  })
})

describe('深圳通知公告', () => {
  const body = '<div id="main" class="article_content"><p>深圳正文</p></div>'
  it('跟随 next；两位年由唯一行展开；缺年原值进入缺日期告警', async () => {
    const r = await run(shenzhen, { '': szList(szRow('a.html', '25-09-03'), 'index_2.html'),
      'index_2.html': szList(szRow('b.html', '09-03')), 'a.html': body, 'b.html': body })
    expect(r.requests).toEqual(['', 'index_2.html', 'a.html', 'b.html'].map(r.abs))
    expect(r.articles[0]).toMatchObject({ publishedAt: '2025-09-03', publisher: '深圳市住房和建设局',
      dateEvidence: [{ source: 'list_row', raw: '25-09-03', normalized: '2025-09-03', twoDigitYearExpanded: true }] })
    expect(r.articles[1]).toMatchObject({ publishedAt: null, dateEvidence: [{ raw: '09-03', normalized: null }] })
    expect(assessArticle(r.column, r.articles[1]).diagnostics.map(d => d.kind)).toEqual(['missing_date'])
  })

  it('元数据优先，缺元数据时取详情时间，显式来源与正文外静态附件均可提取', async () => {
    const info = '<div class="article_info"><span class="f-fl"><i>文章来源：深圳某中心</i><i>发布时间：2025-09-03 11:25</i></span></div>'
    const detail = `<div class="article_article"><h1>详情原题</h1>${info}${body}
      <div class="article_pdf"><a href="first.pdf">公告.pdf</a></div><div id="fjdown"><script>
      var hasFJ = '<a href="second.xlsx">清单.xlsx</a>'; document.write(hasFJ);
      document.write('<a href="third.doc">说明.doc</a>');
      </script></div></div><footer><script>document.write('<a href="other.pdf">无关</a>');</script></footer>`
    const r = await run(shenzhen, { '': szList(szRow('a.html', '25-09-03') + szRow('b.html', '25-09-03')),
      'a.html': detail, 'b.html': '<meta name="PubDate" content="2025-09-04">' + detail.replace('class="article_article"', 'class="detail"') })
    expect(r.articles[0]).toMatchObject({ title: '详情原题', publisher: '深圳某中心', publishedAt: '2025-09-03',
      excerptParagraphs: ['深圳正文'], dateEvidence: [{ source: 'detail_body', raw: '发布时间：2025-09-03 11:25' }, { source: 'list_row' }],
      attachments: [{ name: '公告.pdf', url: r.abs('first.pdf') }, { name: '清单.xlsx', url: r.abs('second.xlsx') },
        { name: '说明.doc', url: r.abs('third.doc') }] })
    expect(r.articles[1]).toMatchObject({ publishedAt: '2025-09-03', dateEvidence: [{ source: 'detail_body' }, { source: 'list_row' }],
      dateConflict: null, rawMeta: { metaPubDate: '2025-09-04' } })
    expect(r.articles[1].attachments).toEqual(r.articles[0].attachments)
  })

  it('以标题和正文日期落款相互印证发文机关，其他正文段落不覆盖来源', async () => {
    const detail = '<h1>深圳市住房保障署关于认购结果的通告</h1><meta name="ContentSource" content="深圳市住房和建设局">' +
      '<div id="main"><p>正文</p><p>深圳市住房保障署</p><p>2026年12月8日</p></div>'
    const r = await run(shenzhen, { '': szList(szRow('a.html', '26-12-08') + szRow('b.html', '26-12-08')),
      'a.html': detail, 'b.html': detail.replace('<p>深圳市住房保障署', '<p>受理机构') })
    expect(r.articles.map(a => a.publisher)).toEqual(['深圳市住房保障署', '深圳市住房和建设局'])
  })

  it('同一行日期不唯一时保留证据，重复 next 不回访', async () => {
    const row = '<li><a href="a.html">公告</a><span>25-09-03</span><span>25-09-02</span></li>'
    const r = await run(shenzhen, { '': szList(row, './'), 'a.html': body })
    expect(r.requests).toEqual(['', 'a.html'].map(r.abs))
    expect(r.articles[0]).toMatchObject({ publishedAt: null, dateEvidence: [{ raw: '25-09-03', normalized: null }] })
  })

  it('最多四个详情同时抓取，单篇失败隔离且保持列表顺序和日期证据', async () => {
    const paths = Array.from({ length: 8 }, (_, i) => `doc${i}.html`)
    const r = await run(shenzhen, { '': szList(paths.map(p => szRow(p, '25-09-03')).join(''), 'index_2.html'),
      ...Object.fromEntries(paths.map((p, i) => [p, i === 2 ? new Error('官网 HTTP 503') : body])) }, 1)
    expect(r.peak).toBe(4)
    expect(r.stats).toEqual({ pagesFetched: 1, listItemsFound: 8, detailPagesFetched: 7 })
    expect(r.articles.map(a => a.originalUrl)).toEqual(paths.map(r.abs))
    expect(r.articles[2]).toMatchObject({ bodyStatus: 'fetch_failed', publishedAt: '2025-09-03', attachments: [], excerptParagraphs: [] })
    expect(r.articles.filter(a => a.bodyStatus === 'ok')).toHaveLength(7)
    expect(r.diagnostics).toEqual([])
    expect(assessArticle(r.column, r.articles[2]).diagnostics.map(d => d.kind)).toEqual(['parse_error'])
  })

  it('带文字 PDF 附件的纯图正文保留 bodyStatus: media_only，不被 attachmentOnlyNotice 覆盖成 ok', async () => {
    const r = await run(yunnan, {
      '': '<div class="news-list"><ul class="list"><li class="list-item"><a href="202612/t1.html">图解政策</a><span class="time">2026-12-20</span></li></ul></div>',
      '202612/t1.html': '<div class="public-title-nav"><div class="title">图解政策</div></div><div id="contentFix"><img src="chart.png"><a href="policy.pdf">政策原文.pdf</a></div>',
    }, 1)
    expect(r.articles[0]).toMatchObject({
      bodyStatus: 'media_only',
      attachments: [{ name: '政策原文.pdf', url: r.abs('202612/policy.pdf') }],
    })
  })
})
