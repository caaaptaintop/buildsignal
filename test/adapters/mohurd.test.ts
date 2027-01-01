import { describe, expect, it } from 'vitest'
import adapter from '../../src/adapters/mohurd.js'
import type { AdapterContext, ColumnDefinition, FetchOptions } from '../../src/contracts/index.js'
import { sources } from '../../src/sources/whitelist.js'

const columns = sources.find(s => s.sourceId === adapter.sourceId)!.columns
const policy = columns.find(c => c.columnId === 'policy')!
const consultations = columns.find(c => c.columnId === 'consultations')!
const origin = new URL(policy.entryUrl).origin
const path = '/api-gateway/jpaas-publish-server/front/page/build/unit'
const body = '<div class="editorContent-box"><div class="editor-content"><p>通知正文</p></div></div>'

function entry(id: string) {
  return `<script src="unused.js" pageId="wrong"></script>
    <script url="${path}" queryData="{'parseType':'bulidstatic','webId':'web-${id}','tplSetId':'tpl-${id}',
    'pageType':'column','tagId':'单元-${id}','editType':'null','pageId':'page-${id}'}"></script>`
}

function page(rows = '') {
  return { code: '200', data: { html: '<div class="page-content"><ul>' + rows + '</ul></div>' } }
}

function row(href: string, consult = false, date = '2024-01-02', title = '') {
  return consult
    ? `<li class="long-deta"><a href="${href}" title="${title}"><span class="title-info">征求意见</span>
        <span class="date-info">截止日期  ${date}</span></a></li>`
    : `<li class="date"><a class="fl" href="${href}" title="${title}">列表原题</a><span class="date-info">${date}</span></li>`
}

function fixture(column: ColumnDefinition, pages: unknown[], detail: (url: string) => string | Promise<string> = () => body,
  entryHtml = entry(column.columnId)) {
  const htmlCalls: { url: string; options?: FetchOptions }[] = []
  const jsonCalls: { url: string; options?: FetchOptions }[] = []
  const ctx: AdapterContext = {
    maxPages: 8,
    async fetchHtml(url, options) {
      htmlCalls.push({ url, options })
      return { url, html: url === column.entryUrl ? entryHtml : await detail(url) }
    },
    async fetchJson<T>(url: string, options?: FetchOptions) {
      const i = jsonCalls.length
      jsonCalls.push({ url, options })
      if (i >= pages.length) throw new Error('多请求了一页')
      return { url, data: pages[i] as T }
    },
  }
  return { ctx, htmlCalls, jsonCalls }
}

describe('住建部栏目', () => {
  it.each(columns)('$columnId 使用本栏参数翻页，重复页停止，详情只抓一次', async column => {
    const consult = column.columnId === 'consultations'
    const a = row('/art/a.html', consult, '2024-01-02', '完整列表标题')
    const duplicate = row('/art/a.html?utm_source=test#other', consult)
    const b = row('/art/b.html', consult)
    const noise = row('/wrong.html', !consult) + '<li><a href="/navigation.html">导航</a></li>'
    const { ctx, jsonCalls, htmlCalls } = fixture(column, [page(a + noise), page(duplicate + b), page(b + duplicate)])
    const result = await adapter.collectColumn(column, ctx)
    expect(result.stats).toEqual({ pagesFetched: 3, listItemsFound: 2, detailPagesFetched: 2 })
    expect(result.articles.map(a => a.title)).toEqual(['完整列表标题', consult ? '征求意见' : '列表原题'])
    expect(result.articles.every(a => a.publisher === '住房和城乡建设部')).toBe(true)
    expect(htmlCalls.map(c => c.url)).toEqual([column.entryUrl, origin + '/art/a.html', origin + '/art/b.html'])
    expect([...jsonCalls, ...htmlCalls.slice(1)].every(c => c.options?.headers?.Referer === column.entryUrl)).toBe(true)
    expect(jsonCalls).toHaveLength(3)
    for (const [i, call] of jsonCalls.entries()) {
      const url = new URL(call.url)
      expect(url.origin + url.pathname).toBe(origin + path)
      const id = column.columnId
      expect(Object.fromEntries(url.searchParams)).toEqual({ webId: 'web-' + id, tplSetId: 'tpl-' + id,
        pageType: 'column', tagId: '单元-' + id, pageId: 'page-' + id, parseType: 'bulidstatic',
        ...(i ? { paramJson: JSON.stringify({ pageNo: i + 1, pageSize: 20 }) } : { editType: 'null' }) })
    }
  })

  it('截止日期只进入 rawMeta，缺少发布时间时保持缺失，即使截止日已经过去', async () => {
    const { ctx } = fixture(consultations, [page(row('/meta.html', true, '2027-01-05')
      + row('/body.html', true) + row('/missing.html', true)), page()], url => {
      if (url.endsWith('/missing.html')) return '<meta name="MakeTime" content="2024-01-01">' + body
      const header = '<div class="editorContent-info"><span class="info">发布时间：2024-01-03 10:00</span></div>'
      return header + (url.endsWith('/meta.html') ? '<meta name="PubDate" content="2024-01-04 17:40">' : '') + body
    })
    const result = await adapter.collectColumn(consultations, ctx)
    expect(result.stats.pagesFetched).toBe(2)
    expect(result.articles.map(a => [a.publishedAt, a.dateEvidence.map(e => e.source), a.rawMeta, a.dateConflict]))
      .toEqual([
        ['2024-01-03', ['detail_body'], { deadline: '2027-01-05', metaPubDate: '2024-01-04 17:40' }, null],
        ['2024-01-03', ['detail_body'], { deadline: '2024-01-02' }, null],
        [null, [], { deadline: '2024-01-02' }, null],
      ])
  })

  it.each([
    { listDate: '2024-11-24', meta: '2024-11-25 17:40', audit: true, conflict: null },
    { listDate: '2024-11-23', meta: '2024-11-24 18:00', audit: false,
      conflict: { listDate: '2024-11-23', detailDate: '2024-11-24' } },
  ])('以可见发布时间与列表对照，按日审计元数据 $meta', async ({ listDate, meta, audit, conflict }) => {
    const visible = '发布时间：2024-11-24 17:01:38'
    const html = `<meta name="PubDate" content="${meta}"><div class="editorContent-info">
      <span class="info">${visible}</span></div>` + body
    const f = fixture(policy, [page(row('/notice.html', false, listDate)), page()], () => html)
    const { articles: [a] } = await adapter.collectColumn(policy, f.ctx)
    expect(a.publishedAt).toBe('2024-11-24')
    expect(a.dateEvidence.map(e => [e.source, e.raw])).toEqual([['detail_body', visible], ['list_row', listDate]])
    expect(a.dateConflict).toEqual(conflict)
    expect(a.rawMeta?.metaPubDate).toBe(audit ? meta : undefined)
  })

  it('可见发布时间缺失或只有空标签时回退到 PubDate', async () => {
    const meta = '2024-01-02 16:10'
    const f = fixture(policy, [page(row('/empty.html') + row('/absent.html')), page()], url => {
      const info = url.endsWith('/empty.html') ? '<div class="editorContent-info"><span class="info">发布时间： </span></div>' : ''
      const hidden = '<div class="editorContent-info" hidden><span class="info">发布时间：2024-01-01</span></div>'
      return `<meta name="PubDate" content="${meta}">` + hidden + info + body
    })
    const result = await adapter.collectColumn(policy, f.ctx)
    for (const a of result.articles) {
      expect(a.publishedAt).toBe('2024-01-02')
      expect(a.dateEvidence.map(e => [e.source, e.raw])).toEqual([['detail_meta', meta], ['list_row', '2024-01-02']])
      expect(a.dateConflict).toBeNull()
      expect(a.rawMeta?.metaPubDate).toBeUndefined()
    }
  })

  it('政策元数据中的发文单位优先于网页来源，保留联合发文单位', async () => {
    const unit = '住房城乡建设部办公厅　自然资源部办公厅'
    const html = '<meta name="ContentSource" content="房地产市场监管司"><div class="centralInfo-box"><ul>' +
      '<li><span class="title">发文单位：</span><p class="text">' + unit + '</p></li></ul></div>' + body
    const f = fixture(policy, [page(row('/policy.html')), page()], () => html)
    expect((await adapter.collectColumn(policy, f.ctx)).articles[0].publisher).toBe(unit)
  })

  it('保留正文和同级下载区的所有附件，忽略外围，记录被拒直链', async () => {
    const filenames = Array.from({ length: 18 }, (_, i) => '标准' + (i + 1) + '.pdf')
    const pdf = (name: string) => `<a href="/cms_files/${name}">${name}</a>`
    const download = '/api-gateway/jpaas-web-server/front/document/download?fileUrl=%2Fcms_files%2F19.docx&fileName='
      + encodeURIComponent('征求意见稿.docx')
    const detail = `<h1>次要标题</h1><div class="content-title"><h3 class="title-text">标准公告原题</h3></div>
      <meta name="ContentSource" content="信息中心"><meta name="PubDate" content="2024-01-01">
      <div class="editorContent-info"><span class="info">来源：中国建设报</span></div>
      <div class="editorContent-box"><div class="editor-content"><p>通知正文</p>${filenames.map(pdf).join('')}</div>
      <div class="editorContent-download">${pdf(filenames[0])}<a href="${download}">下载</a>
      <a href="https://example.org/reject.pdf">外站附件</a></div></div>
      <aside><div class="editorContent-download"><a href="/other.pdf">无关附件</a></div></aside>`
    const { ctx, htmlCalls } = fixture(policy, [page(row('/art/notice.html'))], () => detail)
    ctx.maxPages = 1
    const { articles: [a], diagnostics } = await adapter.collectColumn(policy, ctx)
    expect(a).toMatchObject({ title: '标准公告原题', publisher: '中国建设报', bodyStatus: 'ok',
      dateConflict: { detailDate: '2024-01-01', listDate: '2024-01-02' } })
    expect(a.excerptParagraphs[0]).toBe('通知正文')
    expect(a.excerptParagraphs.join('')).not.toContain('无关附件')
    expect(a.attachments).toEqual([...filenames.map(name => ({ name, url: new URL('/cms_files/' + name, origin).href })),
      { name: '征求意见稿.docx', url: origin + download }])
    expect(diagnostics).toMatchObject([{ kind: 'attachment_rejected', url: origin + '/art/notice.html',
      evidence: { url: 'https://example.org/reject.pdf' } }])
    expect(htmlCalls.map(c => c.url)).toEqual([policy.entryUrl, origin + '/art/notice.html'])
  })

  it('4 个并发槽按列表顺序返回，详情失败隔离，区分纯图和未知模板', async () => {
    const paths = ['failed', 'image', 'unknown', 'ok', 'ok2', 'ok3']
    let active = 0, peak = 0
    const { ctx } = fixture(policy, [page(paths.map(p => row('/' + p + '.html')).join(''))], async url => {
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setTimeout(resolve, 1))
      active--
      if (url.endsWith('/failed.html')) throw new Error('官网暂时不可用')
      if (url.endsWith('/image.html')) return body.replace('<p>通知正文</p>', '<img src="/pic.png">')
      if (url.endsWith('/unknown.html')) return '<main>栏目导航<a href="/peripheral.pdf">外围附件</a></main>'
      return '<meta name="ContentSource" content="标准定额司"><div class="editorContent-title">详情标题</div>' + body
    })
    ctx.maxPages = 1
    const result = await adapter.collectColumn(policy, ctx)
    expect(peak).toBe(4)
    expect(result.stats).toEqual({ pagesFetched: 1, listItemsFound: 6, detailPagesFetched: 5 })
    expect(result.articles.map(a => a.bodyStatus)).toEqual(['fetch_failed', 'media_only', 'unknown_template', 'ok', 'ok', 'ok'])
    expect(result.articles[0]).toMatchObject({ title: '列表原题', publishedAt: '2024-01-02', dateEvidence: [{ source: 'list_row' }] })
    expect(result.articles[2]).toMatchObject({ excerptParagraphs: [], attachments: [] })
    expect(result.articles[3]).toMatchObject({ title: '详情标题', publisher: '标准定额司', excerptParagraphs: ['通知正文'] })
  })

  it('列表误挂外域、附件及下载端点时跳过，在空白尾页结束', async () => {
    const rows = ['/good.html', 'https://example.org/other.html', '/cms_files/out.pdf', '/document/download?id=1'].map(p => row(p))
    const f = fixture(policy, [page(rows.join('')), { code: '200', data: { html: ' ' } }], () => '<h1>正文原题</h1>' + body)
    const result = await adapter.collectColumn(policy, f.ctx)
    expect(result.articles.map(a => a.title)).toEqual(['正文原题'])
    expect(result.stats.pagesFetched).toBe(2)
    expect(f.htmlCalls.map(c => c.url)).toEqual([policy.entryUrl, origin + '/good.html'])
    expect(result.diagnostics.map(d => d.kind)).toEqual(['parse_error', 'parse_error', 'parse_error'])
  })

  it.each([null, { code: 200, data: { html: 'x' } }, { code: '500', data: { html: 'x' } },
    { code: '200', data: {} }, { code: '200', data: { html: [] } }, { code: '200', data: { html: ' ' } },
  ])('拒绝异常 JPaas 响应 %#', async response => {
    await expect(adapter.collectColumn(policy, fixture(policy, [response]).ctx)).rejects.toThrow('JPaas')
  })

  it('入口缺关键参数时不发请求', async () => {
    const f = fixture(policy, [], undefined, entry('test').replace("'pageId'", "'other'"))
    await expect(adapter.collectColumn(policy, f.ctx)).rejects.toThrow('pageId')
    expect(f.jsonCalls).toEqual([])
  })
})
