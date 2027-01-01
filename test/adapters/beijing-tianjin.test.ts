import { describe, expect, it, vi } from 'vitest'
import type { AdapterContext, ColumnDefinition } from '../../src/contracts/index.js'
import beijing from '../../src/adapters/beijing.js'
import tianjin from '../../src/adapters/tianjin.js'
import { assessArticle } from '../../src/db/articles.js'
import { sources } from '../../src/sources/whitelist.js'

vi.mock('node:timers/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:timers/promises')>(), setTimeout: async () => {},
}))

function column(id: string, name: string) {
  return sources.find(s => s.sourceId === id)!.columns.find(c => c.columnId === name)!
}
const policy = column(beijing.sourceId, 'policy')
const normative = column(tianjin.sourceId, 'normative')
const interpretations = column(tianjin.sourceId, 'interpretations')
const notices = column(tianjin.sourceId, 'notices')

function offline(maxPages: number, responses: Map<string, string>) {
  const requests: string[] = []
  let active = 0, peak = 0
  const ctx: AdapterContext = {
    maxPages, fetchJson: () => { throw new Error('unexpected JSON request') },
    async fetchHtml(url) {
      requests.push(url)
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
      const html = responses.get(url)
      if (html === undefined) throw new Error('官网 HTTP 404')
      return { url, html }
    },
  }
  return { ctx, requests, peak: () => peak }
}
const absolute = (c: ColumnDefinition, path: string) => new URL(path, c.entryUrl).href
const bj = (id: string) => absolute(policy, '/bjjs/xxgk/' + id + '/index.shtml')
const tj = (c: ColumnDefinition, id: number) => absolute(c, '202510/t20251015_' + id + '.html')
const bjRow = (url: string, from = '') =>
  '<li><a href="' + url + '" istitle title="同题政策">同题…</a><span class="time">2025-01-02</span><span class="from">' + from + '</span></li>'
const bjGroup = (...rows: string[]) => '<ul class="ej_ulList zcwj">' + rows.join('') + '</ul>'
const next = (name: string, page: number, onclick = false) => {
  const path = name + '-' + page + '.shtml'
  return onclick ? '<a onclick="queryArticleByCondition(this,\'' + path + '\')">下一页</a>'
    : '<a title="下一页" tagname="' + path + '">下一页</a>'
}
const tjList = (...rows: string[]) => '<ul class="pub-list">' + rows.join('') + '</ul>'
const tjRow = (url: string, date = '') =>
  '<li><a class="moverflow" href="' + url + '">原题</a><span class="right">' + date + '</span></li>'

describe('北京双路政策列表', () => {
  it('共享入口，两路各自推进、按规范 URL 去重，保留同题异址与原链接', async () => {
    const ids = ['744055110', '2026120316162376441', '1234567890', '1234567891', '1234567892']
    const [a, b, c, d, e] = ids.map(bj)
    const doc = '<meta name="PubDate" content="2025-01-02"><meta name="ContentSource" content="北京市住建委">' +
      '<nav><a href="/nav.zip">导航附件</a></nav><div id="Zoom" class="xilan_con"><p>第一段</p><p>第二段</p>' +
      '<a href="文件.docx">正文附件</a></div><ul class="attachments"><li><a href="/表格.xlsx">申请表.xlsx</a></li></ul>'
    const responses = new Map([
      [policy.entryUrl, bjGroup(bjRow(a + '?utm_ref=list', '京建法〔2025〕3号'), bjRow(bj('12345678')), bjRow(bj('1'.repeat(23)))) +
        bjGroup(bjRow(b, '联合发布机关')) + next('one', 2) + next('two', 2, true) + next('../other/unrelated', 2)],
      [absolute(policy, 'one-2.shtml'), bjGroup(bjRow(c)) + bjGroup(bjRow(b)) + next('one', 3) + next('two', 2)],
      [absolute(policy, 'one-3.shtml'), bjGroup(bjRow(d)) + bjGroup(bjRow(b)) + next('one', 4)],
      [absolute(policy, 'two-2.shtml'), bjGroup(bjRow(a + '#top')) + bjGroup(bjRow(e)) + next('one', 2)],
      [a + '?utm_ref=list', doc], [b, doc], [c, doc], [d, doc], [e, doc],
    ])
    const mock = offline(3, responses)
    const r = await beijing.collectColumn(policy, mock.ctx)
    expect(mock.requests.slice(0, 4)).toEqual([...responses.keys()].slice(0, 4))
    expect(r.articles.map(x => x.originalUrl)).toEqual([a + '?utm_ref=list', b, c, d, e])
    expect(r.stats).toEqual({ pagesFetched: 4, listItemsFound: 5, detailPagesFetched: 5 })
    expect(r.articles.every(x => x.title === '同题政策')).toBe(true)
    expect(r.articles[0]).toMatchObject({ canonicalUrl: a, bodyStatus: 'ok', publisher: '北京市住建委',
      rawMeta: { fileNum: '京建法〔2025〕3号' }, excerptParagraphs: ['第一段', '第二段', '正文附件'],
      attachments: [{ name: '正文附件', url: new URL('文件.docx', a).href },
        { name: '申请表.xlsx', url: new URL('/表格.xlsx', a).href }],
      publishedAt: '2025-01-02', dateEvidence: [{ source: 'detail_meta' }, { source: 'list_row' }] })
    expect(r.articles[1].publisher).toBe('联合发布机关')
    expect(mock.requests).toHaveLength(9)
    expect(mock.peak()).toBe(4)
  })

  it('失败的分页消耗本路预算，另一条路线仍能取满；单篇失败不影响其他文章', async () => {
    const a = bj('123456789'), b = bj('987654321')
    const a2 = absolute(policy, 'one-2.shtml'), b2 = absolute(policy, 'two-2.shtml')
    const mock = offline(2, new Map([
      [policy.entryUrl, bjGroup(bjRow(a)) + next('one', 2) + next('two', 2)],
      [b2, bjGroup('<li><a href="' + b + '">次页文章</a></li>') + next('one', 2) + next('two', 3)],
      [b, '<div id="Zoom"><img src="/photo.png"></div>'],
    ]))
    const r = await beijing.collectColumn(policy, mock.ctx)
    expect(mock.requests).toEqual([policy.entryUrl, a2, b2, a, b])
    expect(r.stats).toEqual({ pagesFetched: 2, listItemsFound: 2, detailPagesFetched: 1 })
    expect(r.diagnostics).toMatchObject([{ kind: 'parse_error', url: a2, evidence: { page: 2 } }])
    expect(r.articles[0]).toMatchObject({ bodyStatus: 'fetch_failed', publishedAt: '2025-01-02' })
    expect(r.articles[1]).toMatchObject({ bodyStatus: 'media_only', publisher: '北京市住房和城乡建设委员会' })
  })
})

describe('天津常规列表与详情', () => {
  it.each(['404', '空页', '重复页'])('从 index_1 翻页并在%s停止，正文及独立附件区合并', async end => {
    const a = tj(normative, 1), b = tj(normative, 2)
    const first = tjList('<li><a class="moverflow" title="完整规范性文件名" href="' + a + '">文件…</a>' +
      '<a href="' + tj(interpretations, 3) + '">解读</a><span class="right">2025-03-01</span></li>')
    const page2 = absolute(normative, 'index_1.html'), page3 = absolute(normative, 'index_2.html')
    const doc = '<meta name="PubDate" content="2025-03-01"><div class="article_content xl-zw-info">外层标题' +
      '<div class="trs_editor_view TRS_UEDITOR"><p>规范正文</p><a href="x.wps">申请表.wps</a></div></div>' +
      '<ul class="qt-attachments-list"><li><a href="x.wps">申请表.wps</a><a href="/aa.doc">附表.doc</a></li></ul>'
    const responses = new Map([[normative.entryUrl, first], [page2, tjList(tjRow(b))], [a, doc], [b, doc]])
    if (end !== '404') responses.set(page3, end === '空页' ? tjList() : first)
    const mock = offline(8, responses)
    const r = await tianjin.collectColumn(normative, mock.ctx)
    expect(mock.requests).toEqual([normative.entryUrl, page2, page3, a, b])
    expect(r.articles[0]).toMatchObject({ title: '完整规范性文件名', excerptParagraphs: ['规范正文', '申请表.wps'],
      dateEvidence: [{ source: 'detail_meta' }, { source: 'list_row' }],
      attachments: [{ name: '申请表.wps', url: new URL('x.wps', a).href }, { name: '附表.doc', url: new URL('/aa.doc', a).href }] })
    expect(r.diagnostics).toEqual([])
  })

  it('区分普通、纯图、未知、已识别空正文和详情抓取失败，并核实日期证据', async () => {
    const urls = [1, 7154349, 3, 4, 5].map(id => tj(interpretations, id))
    const mock = offline(1, new Map([
      [interpretations.entryUrl, tjList(...urls.map(url => tjRow(url)))],
      [urls[0], '<div class="news-details"><span>来源：单位</span><span>时间： 2025-11-01</span></div>' +
        '<nav>菜单</nav><div id="detail"><div class="detail-content"><p>政策正文</p></div></div>'],
      [urls[1], '<meta name="PubDate" content="2025/10/15 10:06:34"><div id="detail"><div class="detail-content">' +
        '<div class="trs_editor_view TRS_UEDITOR trs_paper_default"><p><img src="./W020251015365117484338.png"></p><p><br></p></div></div></div>'],
      [urls[2], '<main><img src="/decor.png"><p>未识别页面内的文字</p></main>'],
      [urls[3], '<div class="detaile-box"><div id="detail"><div class="detail-content"> </div></div>' +
        '<p>附件：</p><ul><li><a href="x.pdf">附表.pdf</a></li></ul></div>'],
    ]))
    const { articles, stats } = await tianjin.collectColumn(interpretations, mock.ctx)
    expect(articles.map(x => x.bodyStatus)).toEqual(['ok', 'media_only', 'unknown_template', 'ok', 'fetch_failed'])
    expect(articles[0]).toMatchObject({ publishedAt: '2025-11-01', excerptParagraphs: ['政策正文'], dateEvidence: [{ source: 'detail_body' }] })
    expect(articles[1]).toMatchObject({ publishedAt: '2025-10-15', excerptParagraphs: [], dateEvidence: [{ source: 'detail_meta' }] })
    expect(articles[2]).toMatchObject({ publishedAt: null, dateEvidence: [], excerptParagraphs: [] })
    expect(assessArticle(interpretations, articles[2]).diagnostics.map(d => d.kind)).toContain('unknown_template')
    expect(articles[3]).toMatchObject({ excerptParagraphs: [], attachments: [{ name: '附表.pdf' }] })
    expect(assessArticle(interpretations, articles[3]).record?.quarantine.map(d => d.kind)).toContain('parse_error')
    expect(stats.detailPagesFetched).toBe(4)
    expect(mock.requests).toEqual([interpretations.entryUrl, ...urls])
  })
})

describe('天津内联通知公告', () => {
  it('静态解析声明和 push，去重后按日期稳定取 17 条，有效新条越过置顶旧条', async () => {
    const item = (id: number, date: string, href = tj(notices, id)) => 'var item_' + id + ' = {title:"公告' + id +
      '", fileNum:"津建〔2025〕' + id + '号",url:"' + href + '",doctime:"' + date + '"};'
    const ids = Array.from({ length: 21 }, (_, i) => i + 1)
    const declarations = ids.map(id => item(id, id < 3 ? '2020-01-01' : '2025-2-5')).join('\n')
    const order = ids.toReversed()
    const extra = "var item_25 = {'title':'含\\'引号、}、逗号的公告','url':'./202510/t20251015_25.html','fileNum':'津建25号','doctime':'2025/10/1',};"
    const script = declarations + extra + item(40, '2025-12-01') + item(41, '2025-12-01', '/说明.wps') +
      item(42, '2025-12-01', 'https://example.org/t20251015_42.html') +
      'var item_43={title:"动态" + window.makeTitle(),url:"' + tj(notices, 43) + '",doctime:"2025-12-01"};' +
      'allData.push(item_1);allData.push(item_2);allData.push(item_25);allData.push(item_25);' +
      order.map(id => 'allData.push(item_' + id + ');').join('\n') +
      '/*allData.push(item_40)*/ "allData.push(item_40)"; allData.push(item_41);allData.push(item_42);allData.push(item_43);' +
      'throw new Error("脚本不得执行");'
    const window = [25, ...order.slice(0, 16)]
    const responses = new Map([[notices.entryUrl, '<ul id="ulData"></ul><script>' + script + '</script>']])
    for (const id of window) responses.set(tj(notices, id), '<div id="detail"><div class="detail-content">通知正文</div></div>')
    const mock = offline(1, responses)
    const r = await tianjin.collectColumn(notices, mock.ctx)
    expect(mock.requests).toEqual([notices.entryUrl, ...window.map(id => tj(notices, id))])
    expect(r.stats).toEqual({ pagesFetched: 1, listItemsFound: 17, detailPagesFetched: 17 })
    expect(r.articles[0]).toMatchObject({ title: "含'引号、}、逗号的公告", publishedAt: '2025-10-01',
      rawMeta: { fileNum: '津建25号' }, dateEvidence: [{ source: 'list_row' }] })
    expect(r.articles[1].publishedAt).toBe('2025-02-05')
    expect(mock.peak()).toBe(4)
  })

  it('maxPages=2 时从一张实际列表页取满 34 篇，增大预算不会触发请求 index_1.html', async () => {
    const ids = Array.from({ length: 40 }, (_, index) => index + 1)
    const script = ids.map(id => 'var item_' + id + '={url:"' + tj(notices, id) + '", title:"第' + id +
      '条", doctime:"2025-04-01"};allData.push(item_' + id + ');').join('\n')
    const responses = new Map([[notices.entryUrl, '<script>' + script + '</script>']])
    for (const id of ids) responses.set(tj(notices, id), '<div class="trs_editor_view TRS_UEDITOR">公告</div>')
    const mock = offline(2, responses)
    const r = await tianjin.collectColumn(notices, mock.ctx)
    expect(r.stats).toEqual({ pagesFetched: 1, listItemsFound: 34, detailPagesFetched: 34 })
    expect(mock.requests).toEqual([notices.entryUrl, ...ids.slice(0, 34).map(id => tj(notices, id))])
  })

  it('日期缺失时不采用路径日期，详情与列表日期冲突时交给出刊校验', async () => {
    const a = tj(notices, 1), b = tj(notices, 2)
    const mock = offline(2, new Map([
      [notices.entryUrl, '<script>var item_1={title:"无日期", url:"' + a + '",doctime:""};allData.push(item_1);' +
        'var item_2={title:"日期冲突", url:"' + b + '",doctime:"2025-12-02"};allData.push(item_2);</script>'],
      [a, '<div id="detail"><div class="detail-content">正文</div></div>'],
      [b, '<meta name="PubDate" content="2025/12/03 09:00:00"><div class="article_content xl-zw-info">正文</div>'],
    ]))
    const { articles } = await tianjin.collectColumn(notices, mock.ctx)
    expect(articles[0]).toMatchObject({ originalUrl: b, dateConflict: { detailDate: '2025-12-03', listDate: '2025-12-02' } })
    expect(articles[1]).toMatchObject({ originalUrl: a, publishedAt: null, dateEvidence: [] })
  })
})
