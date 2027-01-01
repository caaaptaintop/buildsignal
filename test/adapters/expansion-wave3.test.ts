import { describe, expect, it } from 'vitest'
import changsha from '../../src/adapters/changsha.js'
import guangzhou from '../../src/adapters/guangzhou.js'
import hubei from '../../src/adapters/hubei.js'
import jiaxing from '../../src/adapters/jiaxing.js'
import { politeGap } from '../../src/adapters/polite.js'
import { extractUnitUrl } from '../../src/adapters/zj-jpaas.js'
import shandong, { listRequest } from '../../src/adapters/shandong.js'
import shenyang from '../../src/adapters/shenyang.js'
import zhejiang from '../../src/adapters/zhejiang.js'
import type { AdapterContext, SourceAdapter } from '../../src/contracts/index.js'
import { sources } from '../../src/sources/whitelist.js'

politeGap.ms = 0

function column(adapter: SourceAdapter, columnId: string) {
  const col = sources.find(s => s.sourceId === adapter.sourceId)!.columns.find(c => c.columnId === columnId)!
  expect(col.enabled).toBe(true)
  return col
}

// 脱敏样本：只保留适配器依赖的结构，标题、日期、机构均为虚构。
function ctxFor(pages: Record<string, string>, json: Record<string, unknown> = {}, requests: string[] = []): AdapterContext {
  return {
    maxPages: 1,
    async fetchHtml(url) {
      requests.push(url)
      const html = pages[url]
      if (html === undefined) throw new Error('意外请求: ' + url)
      return { url, html }
    },
    async fetchJson(url) {
      requests.push(url)
      if (!(url in json)) throw new Error('意外 JSON 请求: ' + url)
      return { url, data: json[url] as never }
    },
  } as AdapterContext
}

describe('Wave 3 白名单', () => {
  it('新增 8 个启用栏，且同主体栏目入口互不相同；未达标候选保持停用并写明原因', () => {
    const wanted = ['official-hubei/news', 'official-shenyang/notices', 'official-guangzhou/normative', 'official-guangzhou/interpretations',
      'official-changsha/normative', 'official-shandong/notices', 'official-jiaxing/normative', 'official-zhejiang/news']
    const all = sources.flatMap(s => s.columns)
    for (const key of wanted) {
      const [sourceId, columnId] = key.split('/')
      expect(all.find(c => c.sourceId === sourceId && c.columnId === columnId)?.enabled, key).toBe(true)
    }
    for (const s of sources) expect(new Set(s.columns.map(c => c.entryUrl)).size, s.sourceId).toBe(s.columns.length)
    const skipped = all.filter(c => ['official-guangzhou/work-updates', 'official-shandong/work-updates', 'official-zhejiang/public-notices',
      'official-taizhou/news', 'official-jiaxing/public-notices'].includes(c.sourceId + '/' + c.columnId))
    expect(skipped).toHaveLength(5)
    for (const c of skipped) { expect(c.enabled).toBe(false); expect(c.notes).toMatch(/2026-12-25/) }
  })
})

describe('湖北住建 · 工作动态', () => {
  const col = column(hubei, 'news')
  it('解析 ul#share 列表、index_N.shtml 分页、PubDate 日期、来源与 ul#list 附件', async () => {
    const detail = 'https://zjt.hubei.gov.cn/bmdt/dtyw/gzdt/202612/t20261223_1.shtml'
    const list = (rows: string) => `<ul class="list-menu"><li><a href="./">工作动态</a></li></ul><ul class="list-b hover-style1" id="share">${rows}</ul>`
    const row = (href: string, title: string, date: string) =>
      `<li><h4><a href="${href}" title="${title}">${title}</a></h4><p><span class="date">${date} </span><span>/</span><span class="source">来源：湖北省住房和城乡建设厅</span></p></li>`
    const requests: string[] = []
    const result = await hubei.collectColumn(col, { ...ctxFor({
      [col.entryUrl]: list(row('http://zjt.hubei.gov.cn/bmdt/dtyw/gzdt/202612/t20261223_1.shtml', '全省质量安全监督工作座谈会召开', '2026-12-23')),
      [detail]: '<meta name="ArticleTitle" content="全省质量安全监督工作座谈会召开"><meta name="PubDate" content="2026-12-23 09:10">' +
        '<meta name="ContentSource" content=" 湖北省住房和城乡建设厅">' +
        '<div class="view TRS_UEDITOR"><p>会议要求压实监督责任，加强过程检查。</p></div><ul id="list"><li><a href="./P020261223_1.pdf">会议材料.pdf</a></li></ul>',
    }, {}, requests), maxPages: 1 })
    expect(requests).toEqual([col.entryUrl, detail])
    expect(result.articles).toHaveLength(1)
    expect(result.articles[0]).toMatchObject({ title: '全省质量安全监督工作座谈会召开', publishedAt: '2026-12-23',
      publisher: '湖北省住房和城乡建设厅', bodyStatus: 'ok', originalUrl: detail })
    expect(result.articles[0].bodyParagraphs?.[0]).toContain('压实监督责任')
    expect(result.articles[0].attachments.map(a => a.name)).toEqual(['会议材料.pdf'])
    expect(result.diagnostics).toEqual([])
  })

  it('第 2 页请求 index_1.shtml；规范性文件栏仍走 zcwj.json', async () => {
    const page2 = new URL('index_1.shtml', col.entryUrl).href
    const requests: string[] = []
    const pages = { [col.entryUrl]: '<ul id="share"></ul>' } as Record<string, string>
    await hubei.collectColumn(col, { ...ctxFor(pages, {}, requests), maxPages: 2 })
    // 首页无行时不继续翻页；这里只验证 nextPage 的目标地址形态由有行的首页触发。
    expect(requests).toEqual([col.entryUrl])
    const withRow = '<ul id="share"><li><h4><a href="/bmdt/dtyw/gzdt/202612/t1.shtml" title="甲">甲</a></h4><p><span class="date">2026-12-01</span></p></li></ul>'
    const r2: string[] = []
    const detail1 = new URL('/bmdt/dtyw/gzdt/202612/t1.shtml', col.entryUrl).href
    await hubei.collectColumn(col, { ...ctxFor({ [col.entryUrl]: withRow, [page2]: '<ul id="share"></ul>', [detail1]: '<div class="view"><p>正文</p></div>' }, {}, r2), maxPages: 2 })
    expect(r2).toContain(page2)
    const policy = sources.find(s => s.sourceId === 'official-hubei')!.columns[0]
    const json = new URL('zcwj.json', policy.entryUrl).href
    const r3: string[] = []
    await hubei.collectColumn(policy, ctxFor({}, { [json]: { data: [] } }, r3))
    expect(r3).toEqual([json])
  })
})

describe('沈阳城建 · 通知公告', () => {
  const col = column(shenyang, 'notices')
  const detailHtml = `<meta name="ArticleTitle" content="关于注销部分企业资质证书的公告"><meta name="PubDate" content="2026年12月24日">
    <meta name="ContentSource" content="沈阳市城乡建设局"><div class="article"><h1>关于注销部分企业资质证书的公告</h1>
    <div class="article-inr"><span>2026年12月24日</span><span>来源：沈阳市城乡建设局</span></div>
    <div class="view TRS_UEDITOR"><p>现予以注销，特此公告。</p><p><a href="./W0202612.xlsx">企业名单.xlsx</a></p></div></div>`
  it('解析 ul.page-right-list > li 的标题与 .time 日期，沿用 index_N.html 分页', async () => {
    const detail = new URL('/tzgg/202612/t20261224_1.html', col.entryUrl).href
    const list = '<ul class="page-right-list"><li><i></i><a href="./202612/t20261224_1.html">关于注销部分企业资质证书的公告</a><div class="time fr">2026-12-24</div></li></ul>'
    const result = await shenyang.collectColumn(col, ctxFor({ [col.entryUrl]: list, [detail]: detailHtml }))
    expect(result.articles).toHaveLength(1)
    expect(result.articles[0]).toMatchObject({ title: '关于注销部分企业资质证书的公告', publishedAt: '2026-12-24',
      publisher: '沈阳市城乡建设局', bodyStatus: 'ok' })
    expect(result.articles[0].attachments.map(a => a.name)).toEqual(['企业名单.xlsx'])
  })

  it('局文件发布旧模板（.list-sp）不受影响', async () => {
    const old = sources.find(s => s.sourceId === 'official-shenyang')!.columns.find(c => c.columnId === 'department-documents')!
    const detail = new URL('/zwgk/fdzdgknr/bmwj/202611/t20261105_1.html', old.entryUrl).href
    const list = '<div class="list-sp"><div class="title_futi_time"><div class="title"><a href="./202611/t20261105_1.html"></a><a href="./202611/t20261105_1.html">关于印发某办法的通知</a></div><span class="time_pub">2026-11-05</span></div></div>'
    const result = await shenyang.collectColumn(old, ctxFor({ [old.entryUrl]: list, [detail]: detailHtml }))
    expect(result.articles[0]).toMatchObject({ publishedAt: '2026-12-24', bodyStatus: 'ok' })
    expect(result.stats.listItemsFound).toBe(1)
  })
})

describe('广州住建 · 规范性文件 / 政策解读（gkmlpt）', () => {
  const detailHtml = (title: string, date: string) => `<div class="content"><h1 class="title">${title}</h1><div class="date-row">发布日期：${date} 10:00</div>
    <table><tr><th>发布机构</th><td>广州市住房和城乡建设局</td></tr></table><div class="article-content"><p>为规范管理，现通知如下。</p></div></div>`
  for (const [columnId, id] of [['normative', 1089], ['interpretations', 1091]] as const) {
    it(`${columnId}：分类 ${id} 的 JSON 列表转为 HTML 行，first_publish_time 作列表日期`, async () => {
      const col = column(guangzhou, columnId)
      expect(col.entryUrl).toBe(`https://zfcj.gz.gov.cn/gkmlpt/api/all/${id}?page=1&sid=200028`)
      const url = 'https://zfcj.gz.gov.cn/gkmlpt/content/11/11156/post_11156904.html'
      // 2026-12-16 10:00 +08:00
      const first = Date.parse('2026-12-16T10:00:00+08:00') / 1000
      const result = await guangzhou.collectColumn(col, ctxFor({ [url]: detailHtml('关于推行使用示范文本的通知', '2026-12-16') },
        { [col.entryUrl]: { articles: [{ url, title: '关于推行使用示范文本的通知', first_publish_time: first }, { title: '缺链接' }] } }))
      expect(result.articles).toHaveLength(1)
      expect(result.articles[0]).toMatchObject({ publishedAt: '2026-12-16', publisher: '广州市住房和城乡建设局', bodyStatus: 'ok' })
    })
  }
})

describe('长沙住建 · 规范性文件', () => {
  it('列表标题被截断时以详情页完整标题为准，并解析发布时间与来源', async () => {
    const col = column(changsha, 'normative')
    const detail = new URL('./202612/t20261222_1.html', col.entryUrl).href
    const list = '<div class="xxgk-list"><ul><li><a href="./202612/t20261222_1.html" target="_blan">长沙市住房和城乡建设局 关于进一步规范某项目管理...</a><span>2026-12-21</span></li></ul></div>'
    const html = '<div class="pages_zz"><span>发布时间：2026-12-21</span><span>来源：长沙市住房和城乡建设局</span></div><h1 class="article-title">长沙市住房和城乡建设局 关于进一步规范某项目管理的通知</h1>' +
      '<div class="pages_content"><div id="zoom"><p>各区县（市）住房和城乡建设局：现就有关事项通知如下。</p></div></div>'
    const result = await changsha.collectColumn(col, ctxFor({ [col.entryUrl]: list, [detail]: html }))
    expect(result.articles).toHaveLength(1)
    expect(result.articles[0]).toMatchObject({ title: '长沙市住房和城乡建设局 关于进一步规范某项目管理的通知', publishedAt: '2026-12-21',
      publisher: '长沙市住房和城乡建设局', bodyStatus: 'ok' })
  })
})

describe('山东住建 · 通知公告', () => {
  const col = column(shandong, 'notices')
  it('number=SD1002 作为 infotypeId 走 POST search.jsp，只保留住建系统发布的文章', async () => {
    expect(listRequest(col.entryUrl, 2).body.get('infotypeId')).toBe('SD1002')
    expect(listRequest(col.entryUrl, 2).body.get('currpage')).toBe('2')
    const own = 'http://zjt.shandong.gov.cn/art/2026/12/25/art_102884_1.html?xxgkhide=1'
    const other = 'http://zjt.shandong.gov.cn/art/2026/12/25/art_102884_2.html?xxgkhide=1'
    const list = `<ul class="zfxxgk_zdgkc"><li><a href="${own}">甲通知</a><b>2026-12-25</b></li><li><a href="${other}">乙通知</a><b>2026-12-25</b></li></ul>`
    const detail = (title: string, source: string) => `<meta name="ArticleTitle" content="${title}"><meta name="contentSource" content="${source}">
      <div class="wz_timeshare_box"><span class="time">发布日期：2026-12-25 09:30</span></div><div class="wz_wordbox"><p>正文内容。</p></div>`
    const requests: string[] = []
    const posts: string[] = []
    const ctx = ctxFor({ [own]: detail('甲通知', '山东省住房和城乡建设厅'), [other]: detail('乙通知', '某市人民政府') }, {}, requests)
    const result = await shandong.collectColumn(col, { ...ctx, async fetchHtml(url, options) {
      if (options?.method === 'POST') { posts.push(String(options.body)); return { url, html: list } }
      return ctx.fetchHtml(url, options)
    } })
    expect(posts).toHaveLength(1)
    expect(posts[0]).toContain('infotypeId=SD1002')
    expect(result.articles.map(a => a.title)).toEqual(['甲通知'])
    expect(result.articles[0]).toMatchObject({ publishedAt: '2026-12-25', publisher: '山东省住房和城乡建设厅', bodyStatus: 'ok' })
  })
})

describe('嘉兴住建 · 行政规范性文件 / 浙江住建 · 建设动态（JPaas）', () => {
  const unit = (host: string, id: string) => `<script src="/cms_files/unitbuild.js" webId="1" parseType="bulidstatic" url="/api-gateway/jpaas-publish-server/front/page/build/unit"
    queryData="{'parseType':'bulidstatic','webId':'1','tplSetId':'tpl','pageType':'column','tagId':'信息列表','editType':'null','pageId':'${id}'}"></script>`

  it('嘉兴：time 日期、v1-article-meta 发布日期与来源', async () => {
    const col = column(jiaxing, 'normative')
    const art = 'https://jsj.jiaxing.gov.cn/col/col1229373161/art/2026/art_a1.html'
    const api = extractUnitUrl(unit('jsj.jiaxing.gov.cn', '1229373161'), col.entryUrl)
    const html = '<div class="page-content"><ul><li><a href="/col/col1229373161/art/2026/art_a1.html" title="（有效）关于规范某事项的通知">（有效）关于规范某事项的通知</a><time datetime="2026-11-19">2026-11-19</time></li></ul></div>'
    const detail = '<h1>（有效）关于规范某事项的通知</h1><div class="v1-article-meta"><span>发布日期：2026-11-19 10:05</span><span>信息来源：办公室</span></div>' +
      '<div id="zoom"><p>各县（市、区）建设局：现就有关事项通知如下。</p></div>'
    const result = await jiaxing.collectColumn(col, ctxFor({ [col.entryUrl]: unit('jsj.jiaxing.gov.cn', '1229373161'), [art]: detail },
      { [api.href]: { code: '200', data: { html } } }))
    expect(result.articles).toHaveLength(1)
    expect(result.articles[0]).toMatchObject({ publishedAt: '2026-11-19', publisher: '办公室', bodyStatus: 'ok' })
  })

  it('浙江：.page-content > a + span 列表，详情 td 内发布时间与来源', async () => {
    const col = column(zhejiang, 'news')
    expect(col.entryUrl).toBe('https://jst.zj.gov.cn/col/col1569971/index.html')
    const art = 'https://jst.zj.gov.cn/art/2026/12/21/art_1569971_1.html'
    const api = extractUnitUrl(unit('jst.zj.gov.cn', '1569971'), col.entryUrl)
    const html = '<div class="page-content"><a href="/art/2026/12/21/art_1569971_1.html" title="全省建筑工地安全检查启动">全省建筑工地安全检查启动</a><span>2026-\n 12-\n 21</span></div>'
    const detail = '<h1>全省建筑工地安全检查启动</h1><table><tr><td>发布时间：2026-12-21 来源：浙江省住房和城乡建设厅</td></tr></table><div id="zoom"><p>12月21日起开展检查。</p></div>'
    const result = await zhejiang.collectColumn(col, ctxFor({ [col.entryUrl]: unit('jst.zj.gov.cn', '1569971'), [art]: detail },
      { [api.href]: { code: '200', data: { html } } }))
    expect(result.articles).toHaveLength(1)
    expect(result.articles[0]).toMatchObject({ title: '全省建筑工地安全检查启动', publishedAt: '2026-12-21', publisher: '浙江省住房和城乡建设厅', bodyStatus: 'ok' })
  })
})
