import { describe, expect, it } from 'vitest'
import anhui from '../../src/adapters/anhui.js'
import chongqing from '../../src/adapters/chongqing.js'
import guangdong from '../../src/adapters/guangdong.js'
import henan from '../../src/adapters/henan.js'
import { loadAdapter } from '../../src/adapters/registry.js'
import shanxi from '../../src/adapters/shanxi.js'
import suzhou from '../../src/adapters/suzhou.js'
import type { SourceAdapter, SourceId } from '../../src/contracts/index.js'
import { assessArticle } from '../../src/db/articles.js'
import { sources } from '../../src/sources/whitelist.js'

async function run(adapter: SourceAdapter, pages: Record<string, string | Error>, maxPages = 5) {
  const column = sources.find(s => s.sourceId === adapter.sourceId)!.columns[0]
  const abs = (href: string) => new URL(href, column.entryUrl).href
  const fixtures = new Map(Object.entries(pages).map(([url, value]) => [abs(url), value]))
  const requests: string[] = []
  const result = await adapter.collectColumn(column, {
    maxPages,
    async fetchHtml(url) {
      requests.push(url)
      const value = fixtures.get(url)
      if (value instanceof Error) throw value
      if (value === undefined) throw new Error('意外请求: ' + url)
      return { url, html: value }
    },
    async fetchJson() { throw new Error('此栏目只提供 HTML') },
  })
  expect(requests.filter(url => !fixtures.has(url))).toEqual([])
  return { ...result, requests, abs, column }
}

describe('M3 Batch 1 白名单与适配器加载', () => {
  it('50 主体 81 启用栏完整配置，6 个 Batch 1 适配器可按 sourceId 自动加载', async () => {
    expect(sources).toHaveLength(50)
    expect(sources.flatMap(s => s.columns).filter(c => c.enabled)).toHaveLength(81)
    const ids: SourceId[] = [
      'official-guangdong', 'official-chongqing', 'official-henan',
      'official-shanxi', 'official-suzhou', 'official-anhui',
    ]
    for (const id of ids) {
      const adapter = await loadAdapter(id)
      expect(adapter?.sourceId).toBe(id)
    }
  })
})

describe('广东住建 · 公示公告', () => {
  const row = (href: string, title: string, date: string) =>
    `<li><a href="${href}" title="${title}"><script>var a='0';document.write('${title}')</script></a><h6 class="mb-2">${date}</h6></li>`
  const list = (...rows: string[]) => `<ul class="news_group_list">${rows.join('')}</ul>`

  it('升级同主机 HTTP，解析中文日期与 index_n 分页，按日核对 PubDate，本网回退并提取 #ATTACHMENTS', async () => {
    const p1 = '/xxgk/gsgg/content/post_1.html'
    const p2 = '/xxgk/gsgg/content/post_2.html'
    const r = await run(guangdong, {
      '': list(row('http://zfcxjst.gd.gov.cn' + p1, '广东关于发布公示名单的通知', '2026年12月08日')),
      'index_2.html': list(row('http://zfcxjst.gd.gov.cn' + p2, '广东第二页公示', '2026年12月05日')),
      'index_3.html': new Error('官网 HTTP 404'),
      [p1]: `<meta name="ArticleTitle" content="广东关于发布公示名单的通知">
        <meta name="PubDate" content="2026-12-08 18:45">
        <meta name="ContentSource" content="本网">
        <h1>扫描二维码，分享到微信</h1>
        <div class="news-title-date">2026-12-08&nbsp;&nbsp;10:15&nbsp;&nbsp;&nbsp;&nbsp;来源：本网</div>
        <div class="news-article"><p>广东公示正文内容。</p></div>
        <div id="ATTACHMENTS"><a href="/attachment/0/555/gd-list.pdf">附件1：公示名单.pdf</a></div>`,
      [p2]: `<meta name="ArticleTitle" content="广东第二页公示">
        <meta name="PubDate" content="2026-12-06 09:00">
        <meta name="ContentSource" content="建筑市场监管处">
        <div class="news-title-date">2026-12-05 14:00</div>
        <div class="news-article"><p>第二页正文。</p></div>`,
    })
    expect(r.diagnostics).toEqual([])
    expect(r.requests).toEqual(['', 'index_2.html', 'index_3.html', p1, p2].map(r.abs))
    expect(r.stats).toEqual({ pagesFetched: 2, listItemsFound: 2, detailPagesFetched: 2 })
    expect(r.articles[0]).toMatchObject({
      title: '广东关于发布公示名单的通知',
      originalUrl: 'https://zfcxjst.gd.gov.cn' + p1,
      publisher: '广东省住房和城乡建设厅',
      publishedAt: '2026-12-08',
      dateConflict: null,
      bodyStatus: 'ok',
      excerptParagraphs: ['广东公示正文内容。'],
      attachments: [{ name: '附件1：公示名单.pdf', url: 'https://zfcxjst.gd.gov.cn/attachment/0/555/gd-list.pdf' }],
    })
    expect(assessArticle(r.column, r.articles[0]).record?.quarantine).toEqual([])
    expect(r.articles[1]).toMatchObject({
      publisher: '建筑市场监管处',
      publishedAt: '2026-12-05',
      dateConflict: null,
      rawMeta: { metaPubDate: '2026-12-06 09:00' },
    })
    expect(assessArticle(r.column, r.articles[1]).diagnostics).toEqual([])
  })

  it('首页 404 记录栏目失败', async () => {
    const r = await run(guangdong, { '': new Error('官网 HTTP 404') })
    expect(r.diagnostics).toMatchObject([{ kind: 'column_failed', evidence: { page: 1 } }])
  })
})

describe('重庆住建 · 公示公告', () => {
  const row = (href: string, title: string, date: string) =>
    `<li><a class="e" href="${href}" title="${title}">${title}</a><span>${date}</span></li>`
  const list = (...rows: string[]) => `<ul class="gl-l">${rows.join('')}</ul>`

  it('按 index_{n-1} 分页，优先 .TRS_UEDITOR 并回退 .zwxl-article，同时提取普通链接与 hasFJ 静态附件', async () => {
    const p1 = './202612/t20261209_16582530.html'
    const p2 = './202612/t20261208_16582000.html'
    const r = await run(chongqing, {
      '': list(row(p1, '重庆特种作业名单公告', '2026-12-09')),
      'index_1.html': list(row(p2, '重庆旧模板公告', '2026-12-08')),
      [p1]: `<meta name="ArticleTitle" content="重庆特种作业名单公告">
        <meta name="PubDate" content="2026-12-09 16:25">
        <meta name="ContentSource" content="建管处">
        <div class="zwxl-bar"><span>日期：</span><span class="con">2026-12-09</span><span>字体：</span></div>
        <div class="zwxl-article">
          <div class="TRS_UEDITOR"><p>重庆正文第一段。</p><a href="./normal.pdf">正文附件.pdf</a></div>
          <script>
            var hasFJ='<a href="./P02026120901.docx">附件1：名单.docx</a><BR/><a href="./normal.pdf">下载</a>';
            document.write('<a href="' + dynamicUrl + '">动态拼接忽略</a>');
          </script>
        </div>`,
      [p2]: `<meta name="PubDate" content="2026-12-08 09:00">
        <div class="zwxl-bar"><span class="con">日期：2026-12-08</span></div>
        <div class="zwxl-article"><p>回退正文容器内容。</p></div>`,
    }, 2)
    expect(r.requests).toEqual(['', 'index_1.html', p1, p2].map(r.abs))
    expect(r.articles[0]).toMatchObject({
      title: '重庆特种作业名单公告',
      publisher: '建管处',
      publishedAt: '2026-12-09',
      dateConflict: null,
      bodyStatus: 'ok',
      excerptParagraphs: ['重庆正文第一段。', '正文附件.pdf'],
      attachments: [
        { name: '正文附件.pdf', url: r.abs('./202612/normal.pdf') },
        { name: '附件1：名单.docx', url: r.abs('./202612/P02026120901.docx') },
      ],
    })
    expect(assessArticle(r.column, r.articles[0]).record?.quarantine).toEqual([])
    expect(r.articles[1]).toMatchObject({
      publisher: '重庆市住房和城乡建设委员会',
      publishedAt: '2026-12-08',
      bodyStatus: 'ok',
      excerptParagraphs: ['回退正文容器内容。'],
    })
  })
})

describe('河南住建 · 通知公告', () => {
  const row = (href: string, title: string, date: string) =>
    `<li><a href="${href}">${title}</a><span class="date">${date}</span></li>`
  const list = (...rows: string[]) => `<div class="newsList"><ul>${rows.join('')}</ul></div>`

  it('升级同主机 HTTP，按 index_{n-1} 分页，兼容 xcoss.henan.gov.cn 官方附件域并拦截越权外域', async () => {
    const p1 = '/2026/12-08/3456111.html'
    const p2 = '/2026/12-05/3455000.html'
    const r = await run(henan, {
      '': list(row('http://hnjs.henan.gov.cn' + p1, '河南绿色建材采信目录公告', '2026-12-08')),
      'index_1.html': list(row(p2, '河南第二页通知', '2026-12-05')),
      [p1]: `<meta name="ArticleTitle" content="河南绿色建材采信目录公告">
        <meta name="PubDate" content="2026-12-08 17:33:58.0">
        <meta name="ContentSource" content="科技与标准处">
        <div class="moreInfo"><div class="source"><span>发布日期：2026-12-08</span><span>信息来源：科技与标准处</span></div></div>
        <div id="content"><div class="conBox"><p>河南公示正文。</p>
          <a href="https://xcoss.henan.gov.cn/henan/2026/catalog.xlsx">绿色建材采信目录.xlsx</a>
          <a href="/upload/local-note.pdf">填写说明.pdf</a>
          <a href="https://untrusted.example/bad.pdf">非法外链.pdf</a>
        </div></div>`,
      [p2]: `<meta name="PubDate" content="2026-12-05 08:00:00.0">
        <div class="moreInfo"><div class="source"><span>发布日期：2026-12-05</span></div></div>
        <div id="content"><div class="conBox"><p>河南第二页正文。</p></div></div>`,
    }, 2)
    expect(r.requests).toEqual(['', 'index_1.html', p1, p2].map(r.abs))
    expect(r.articles[0]).toMatchObject({
      originalUrl: 'https://hnjs.henan.gov.cn' + p1,
      publisher: '科技与标准处',
      publishedAt: '2026-12-08',
      dateConflict: null,
      attachments: [
        { name: '绿色建材采信目录.xlsx', url: 'https://xcoss.henan.gov.cn/henan/2026/catalog.xlsx' },
        { name: '填写说明.pdf', url: 'https://hnjs.henan.gov.cn/upload/local-note.pdf' },
      ],
    })
    expect(r.diagnostics).toMatchObject([{ kind: 'attachment_rejected', evidence: { url: 'https://untrusted.example/bad.pdf' } }])
    expect(assessArticle(r.column, r.articles[0]).record?.quarantine).toEqual([])
    expect(r.articles[1].publisher).toBe('河南省住房和城乡建设厅')
  })
})

describe('山西住建 · 政策文件', () => {
  const row = (href: string, title: string, date: string) =>
    `<li><a class="text_p" href="${href}" title="${title}">${title.slice(0, 8)}</a><a class="text_span"><span>${date}</span></a></li>`
  const list = (...rows: string[]) => `<div class="towpage_ulli"><ul>${rows.join('')}</ul></div>`

  it('按 index_{n-1}.shtml 分页，无 PubDate 时解析发表日期，绝不将正文落款日误作发布日期', async () => {
    const p1 = './202612/t20261208_10281570.shtml'
    const p2 = './202611/t20261106_10254721.shtml'
    const r = await run(shanxi, {
      '': list(row(p1, '山西住宅专项维修资金管理办法', '2026-12-08')),
      'index_1.shtml': list(row(p2, '缺日期政策文件', '')),
      [p1]: `<div class="detail">
          <h1>山西住宅专项维修资金管理办法</h1>
          <h6><span>发表日期：\n              2026-12-08</span><span>来源：山西省住房和城乡建设厅 房地产市场监管处</span></h6>
          <div class="Article_c"><div class="TRS_UEDITOR"><p>管理办法正文。</p><p>2026年12月1日</p></div>
            <a href="./policy.pdf">办法全文.pdf</a></div>
        </div>`,
      [p2]: `<div class="detail">
          <h1>缺日期政策文件</h1>
          <h6><span>来源：山西省住房和城乡建设厅</span></h6>
          <div class="Article_c"><p>正文内容。</p><p>2026年11月1日</p></div>
        </div>`,
    }, 2)
    expect(r.requests).toEqual(['', 'index_1.shtml', p1, p2].map(r.abs))
    expect(r.articles[0]).toMatchObject({
      title: '山西住宅专项维修资金管理办法',
      publisher: '山西省住房和城乡建设厅 房地产市场监管处',
      publishedAt: '2026-12-08',
      dateConflict: null,
      dateEvidence: [{ source: 'detail_body', raw: '2026-12-08', normalized: '2026-12-08' }, { source: 'list_row', raw: '2026-12-08', normalized: '2026-12-08' }],
      attachments: [{ name: '办法全文.pdf', url: r.abs('./202612/policy.pdf') }],
    })
    expect(assessArticle(r.column, r.articles[0]).record?.quarantine).toEqual([])
    expect(r.articles[1]).toMatchObject({ publishedAt: null, bodyStatus: 'ok' })
    expect(assessArticle(r.column, r.articles[1]).diagnostics.map(d => d.kind)).toEqual(['missing_date'])
  })
})

describe('苏州住建 · 通知公告', () => {
  const row = (href: string, title: string, date: string) =>
    `<li class="ewb-list-node"><a href="${href}" title="${title}">${title}</a><span class="ewb-list-date">${date}</span></li>`
  const list = (...rows: string[]) => `<ul class="ewb-list">${rows.join('')}</ul>`

  it('首屏置顶旧文与新文逐条独立解析日期，nav_list_{n} 分页，纯附件通知补客观说明段落保持 ok，纯图无附件保持 media_only', async () => {
    const pinned = '/szszjj/tzgg/202601/report.shtml'
    const recent = '/szszjj/tzgg/202612/notice.shtml'
    const poster = '/szszjj/tzgg/202612/poster.shtml'
    const r = await run(suzhou, {
      '': list(
        row(pinned, '政府网站工作年度报表（2025年度）', '2026-01-20'),
        row(recent, '关于核发燃气经营许可证的通告', '2026-12-08'),
      ),
      'nav_list_2.shtml': list(row(poster, '一图读懂施工安全指南', '2026-12-01')),
      [pinned]: `<meta name="ArticleTitle" content="政府网站工作年度报表（2025年度）">
        <meta name="PubDate" content="2026-01-20 15:21:20">
        <p class="ewb-article-remind">【来源 ：苏州市住房和城乡建设局】 【发布日期 ：2026-01-20 15:20】</p>
        <div id="zoom"><img src="/default/images/icon16/pdf.gif"><a href="report/files/2025.pdf" title="年度报表.pdf"></a></div>`,
      [recent]: `<meta name="ArticleTitle" content="关于核发燃气经营许可证的通告">
        <meta name="PubDate" content="2026-12-08 09:10:00">
        <p class="ewb-article-remind">【来源 ：苏州市住房和城乡建设局】 【发布日期 ：2026-12-08 09:05】</p>
        <div id="zoom"><p>现将核发情况通告如下。</p></div>`,
      [poster]: `<meta name="ArticleTitle" content="一图读懂施工安全指南">
        <meta name="PubDate" content="2026-12-01 10:00:00">
        <p class="ewb-article-remind">【发布日期 ：2026-12-01 10:00】</p>
        <div id="zoom"><p><img src="poster.png"></p></div>`,
    }, 2)
    expect(r.requests).toEqual(['', 'nav_list_2.shtml', pinned, recent, poster].map(r.abs))
    expect(r.articles[0]).toMatchObject({
      publishedAt: '2026-01-20',
      dateConflict: null,
      bodyStatus: 'ok',
      excerptParagraphs: ['本文主要内容以官网附件形式发布，请通过下方官网附件直链或官网原文查看。'],
      attachments: [{ name: '年度报表.pdf', url: r.abs('/szszjj/tzgg/202601/report/files/2025.pdf') }],
    })
    expect(assessArticle(r.column, r.articles[0]).record?.quarantine).toEqual([])
    expect(r.articles[1]).toMatchObject({ publishedAt: '2026-12-08', dateConflict: null, bodyStatus: 'ok' })
    expect(r.articles[2]).toMatchObject({ publishedAt: '2026-12-01', bodyStatus: 'media_only', excerptParagraphs: [], attachments: [] })
  })
})

describe('安徽住建 · 通知公告', () => {
  const row = (href: string, title: string, date: string) =>
    `<li><div class="doc-title"><a href="${href}" title="${title}">${title}</a></div><div class="doc-time"><span class="date">${date}</span></div></li>`

  it('优先 list-6813251 并兼容 ul.doc_list，?pageIndex={n} 分页，映射省住房城乡建设厅，提取 /group4/M00 附件', async () => {
    const p1 = '/wjgk/tzgg/58441741.html'
    const p2 = '/wjgk/tzgg/58436171.html'
    const r = await run(anhui, {
      '': `<ul class="doc_list list-6813251">${row(p1, '安徽竞赛名单公示', '2026-12-10')}</ul>
        <aside><ul class="doc_list">${row('/wjgk/tzgg/sidebar.html', '侧栏干扰', '2026-01-01')}</ul></aside>`,
      '/content/column/6813251?pageIndex=2': `<ul class="doc_list">${row(p2, '安徽二级建造师注册公告', '2026-12-04')}</ul>`,
      [p1]: `<meta name="ArticleTitle" content="安徽竞赛名单公示">
        <meta name="PubDate" content="2026-12-10 11:00">
        <meta name="ContentSource" content="省住房城乡建设厅">
        <div class="newsinfo"><span>日期：2026-12-10 10:55</span><span>信息来源：省住房城乡建设厅</span></div>
        <div class="con_main"><div class="newscontnet"><p>现将获奖名单予以公示。</p>
          <a href="/group4/M00/01/23/wKgBAWlist.xlsx">拟获奖名单.xlsx</a></div></div>`,
      [p2]: `<meta name="ArticleTitle" content="安徽二级建造师注册公告">
        <meta name="PubDate" content="2026-12-04 08:30">
        <meta name="ContentSource" content="执业资格注册中心">
        <div class="newsinfo"><span>日期：2026-12-04 08:30</span></div>
        <div class="con_main"><div class="newscontnet"><p>第二页公告正文。</p></div></div>`,
    }, 2)
    expect(r.requests).toEqual(['', '/content/column/6813251?pageIndex=2', p1, p2].map(r.abs))
    expect(r.articles[0]).toMatchObject({
      publisher: '安徽省住房和城乡建设厅',
      publishedAt: '2026-12-10',
      dateConflict: null,
      attachments: [{ name: '拟获奖名单.xlsx', url: 'https://dohurd.ah.gov.cn/group4/M00/01/23/wKgBAWlist.xlsx' }],
    })
    expect(assessArticle(r.column, r.articles[0]).record?.quarantine).toEqual([])
    expect(r.articles[1]).toMatchObject({ publisher: '执业资格注册中心', publishedAt: '2026-12-04' })
  })
})
