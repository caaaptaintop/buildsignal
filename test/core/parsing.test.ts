import { afterEach, expect, it, vi } from 'vitest'
import beijing from '../../src/adapters/beijing.js'
import mohurd from '../../src/adapters/mohurd.js'
import shanghai from '../../src/adapters/shanghai.js'
import suzhou from '../../src/adapters/suzhou.js'
import {
  articleTiers,
  coreTracks,
  docStages,
  docTypes,
  domainTags,
  generalDomains,
} from '../../src/ai/types.js'
import type { AdapterContext } from '../../src/contracts/index.js'
import { normalizePublicationDate, resolvePublicationDate } from '../../src/shared/date.js'
import { extractBodyBlocks, extractBodyParagraphs, extractExcerptParagraphs, isMediaOnly, paragraphsToBlocks } from '../../src/shared/html.js'
import { extractAttachments } from '../../src/shared/attachments.js'
import { canonicalizeUrl, isAllowedUrl, resolveAbsoluteUrl } from '../../src/shared/url.js'
import { assertZeroLlmMode } from '../../src/shared/config.js'
import { sources } from '../../src/sources/whitelist.js'

afterEach(() => vi.unstubAllEnvs())

it('独立页尾控件在节选、正文和结构化正文中去掉，保留正文语句与相邻表格', () => {
  const body = '<p>施工单位应打印本页确认书，并上传留档。</p><table><tr><th>指标</th><th>数值</th></tr><tr><td>平台</td><td>20</td></tr></table>'
  const tail = '<p>扫一扫在手机打开当前页</p><p>【关闭当前页面】</p>'
  expect(extractExcerptParagraphs(body + tail)).toEqual(extractExcerptParagraphs(body))
  expect(extractBodyParagraphs(body + tail)).toEqual(extractBodyParagraphs(body))
  expect(extractBodyBlocks(body + tail)).toEqual(extractBodyBlocks(body))
  expect(extractBodyBlocks(body + tail).some(block => block.type === 'table')).toBe(true)
  expect(paragraphsToBlocks(['扫码获取申请表。', '【关闭当前页面】'])).toEqual([
    { type: 'paragraph', role: 'body', text: '扫码获取申请表。' },
  ])
})

it('解包单列布局表，保留真实数据表、跨行跨列和白名单对齐值', () => {
  const blocks = extractBodyBlocks(`<table><tr><td>
    <p>各有关单位：</p><h2>一、总体要求</h2><p><b>（一）适用范围</b></p>
    <p>正文内容。<script>alert(1)</script><img src="https://tracker.example/a"></p>
    <table><caption>公开指标</caption><thead><tr><td colspan="2" align="center">分类</td><th>数值</th></tr></thead>
    <tbody><tr><th rowspan="2">分组</th><td style="text-align:right;background:red">甲<br>乙</td><td>&lt;img onerror=x&gt;</td></tr>
    <tr><td>丙</td><td>42</td></tr></tbody></table>
    <ul><li>一项</li><li>二项</li></ul><blockquote><p>第一条引文</p><p>第二条引文</p></blockquote>
    <p>附件：相关文件</p><p>广东省住房和城乡建设厅</p><p>2026年12月10日</p>
    </td></tr></table>`)
  expect(blocks).toEqual([
    { type: 'paragraph', role: 'salutation', text: '各有关单位：' },
    { type: 'heading', level: 2, text: '一、总体要求' },
    { type: 'heading', level: 3, text: '（一）适用范围' },
    { type: 'paragraph', role: 'body', text: '正文内容。' },
    { type: 'table', caption: '公开指标', rows: [
      { cells: [{ text: '分类', header: true, colspan: 2, align: 'center' }, { text: '数值', header: true }] },
      { cells: [{ text: '分组', header: true, rowspan: 2 }, { text: '甲\n乙', align: 'right' }, { text: '<img onerror=x>' }] },
      { cells: [{ text: '丙' }, { text: '42' }] },
    ] },
    { type: 'list', ordered: false, items: ['一项', '二项'] },
    { type: 'blockquote', paragraphs: ['第一条引文', '第二条引文'] },
    { type: 'paragraph', role: 'attachment_list', text: '附件：相关文件' },
    { type: 'paragraph', role: 'signature', text: '广东省住房和城乡建设厅' },
    { type: 'paragraph', role: 'date', text: '2026年12月10日' },
  ])
})

it('存量纯文本排版识别公文层级和落款，保留长正文及中段的独立日期', () => {
  const long = '（一）' + '这是一段较长的正文内容'.repeat(8) + '。'
  expect(paragraphsToBlocks(['各区住房城乡建设委：', '第一章 总则', '第一节 对象', '1. 适用条件', long,
    '2026-12-01', '详见规定。', '附件：', '1. 清单', '北京市住房和城乡建设委员会', '2026年12月10日'])).toEqual([
    { type: 'paragraph', role: 'salutation', text: '各区住房城乡建设委：' },
    { type: 'heading', level: 2, text: '第一章 总则' },
    { type: 'heading', level: 3, text: '第一节 对象' },
    { type: 'heading', level: 4, text: '1. 适用条件' },
    { type: 'paragraph', role: 'body', text: long },
    { type: 'paragraph', role: 'body', text: '2026-12-01' },
    { type: 'paragraph', role: 'body', text: '详见规定。' },
    { type: 'paragraph', role: 'attachment_list', text: '附件：' },
    { type: 'paragraph', role: 'attachment_list', text: '1. 清单' },
    { type: 'paragraph', role: 'signature', text: '北京市住房和城乡建设委员会' },
    { type: 'paragraph', role: 'date', text: '2026年12月10日' },
  ])
})

it('数据表的内嵌表作为格内文本保留，引用内的数据表独立保留', () => {
  const inside = '<table><tr><td>甲</td><td>乙</td></tr></table>'
  const blocks = extractBodyBlocks(`<table><thead><tr><th>对象</th><th>指标</th></tr></thead>
    <tr><td>工程</td><td>${inside}</td></tr></table><blockquote>引用文字${inside}</blockquote>`)
  expect(blocks.map(block => block.type)).toEqual(['table', 'blockquote', 'table'])
  expect(blocks[0]).toMatchObject({ rows: [expect.anything(), { cells: [{ text: '工程' }, { text: '甲\n乙' }] }] })
  expect(blocks[1]).toMatchObject({ paragraphs: ['引用文字'] })
  expect(extractBodyBlocks(`<ol><li>${inside}</li><li>下一项</li></ol>`)).toMatchObject([
    { type: 'list', ordered: true, items: ['见下表', '下一项'] }, { type: 'table' },
  ])
})

it('政务报表的普通 td 列名位于短文本行和数值行的边界时补为表头', () => {
  expect(extractBodyBlocks('<table><tr><td>序号</td><td>指标</td></tr><tr><td>1</td><td>保障率</td></tr></table>'))
    .toMatchObject([{ type: 'table', rows: [
      { cells: [{ text: '序号', header: true }, { text: '指标', header: true }] },
      { cells: [{ text: '1' }, { text: '保障率' }] },
    ] }])
  const blocks = extractBodyBlocks('<table><tr><td>申请对象</td><td>本市居民</td></tr><tr><td>办理时限</td><td>30</td></tr></table>')
  expect(blocks).toEqual([{ type: 'table', rows: [
    { cells: [{ text: '申请对象' }, { text: '本市居民' }] },
    { cells: [{ text: '办理时限' }, { text: '30' }] },
  ] }])
})

it('M1 默认零模型，拒绝所有其他配置值', () => {
  vi.stubEnv('MODEL_CALLS_ENABLED', undefined)
  expect(assertZeroLlmMode()).toBe(false)
  for (const value of ['true', '1', '', 'False']) {
    vi.stubEnv('MODEL_CALLS_ENABLED', value)
    expect(assertZeroLlmMode).toThrow('MODEL_CALLS_ENABLED=false')
  }
})

it('保留业务参数与同名参数的顺序，校验精确主机与通配子域边界', () => {
  expect(canonicalizeUrl('https://example.org/a?utm_source=x&id=2&area=3&id=1&articleId=7#top'))
    .toBe('https://example.org/a?area=3&articleId=7&id=2&id=1')
  expect(resolveAbsoluteUrl('https://a.gov.cn/a/list', './detail?id=7')).toBe('https://a.gov.cn/a/detail?id=7')
  expect(isAllowedUrl('https://files.a.gov.cn/x', ['a.gov.cn'])).toBe(true)
  expect(isAllowedUrl('https://sub.zjt.hubei.gov.cn/x', ['zjt.hubei.gov.cn'])).toBe(false)
  expect(isAllowedUrl('https://sub.zjt.hubei.gov.cn/x', ['*.zjt.hubei.gov.cn'])).toBe(true)
  expect(isAllowedUrl('https://zjt.hubei.gov.cn/x', ['zjt.hubei.gov.cn'])).toBe(true)
  for (const url of ['ftp://a.gov.cn/a','https://a.gov.cn:8899','https://a.gov.cn.evil.org/', 'https://b.gov.cn/']) {
    expect(isAllowedUrl(url, ['a.gov.cn'])).toBe(false)
  }
})

it('extractExcerptParagraphs 与 extractBodyParagraphs 保留 HTML 表格单元格边界防粘连（含嵌套 <p>）', () => {
  const tableHtml = '<table><tr><th>序号</th><th>企业名称</th><th>法定代表人</th></tr><tr><td>1</td><td>甲公司</td><td>张三</td></tr></table>'
  expect(extractExcerptParagraphs(tableHtml)).toEqual(['序号 | 企业名称 | 法定代表人', '1 | 甲公司 | 张三'])
  expect(extractBodyParagraphs(tableHtml)).toEqual(['序号 | 企业名称 | 法定代表人', '1 | 甲公司 | 张三'])
  const nestedHtml = '<table><tr><td><p>序号</p></td><td><p>企业名称</p></td><td><p>法定代表人</p></td></tr><tr><td><p>1</p></td><td><p>甲公司</p></td><td><p>张三</p></td></tr></table>'
  expect(extractExcerptParagraphs(nestedHtml)).toEqual(['序号 | 企业名称 | 法定代表人', '1 | 甲公司 | 张三'])
  expect(extractBodyParagraphs(nestedHtml)).toEqual(['序号 | 企业名称 | 法定代表人', '1 | 甲公司 | 张三'])
  expect(isMediaOnly('<img src="chart.png"><a href="policy.pdf">政策原文.pdf</a>')).toBe(true)
})

it('校验闰日、日期字段和北京时间跨日', () => {
  for (const raw of ['2026-02-30','1900-02-29','2026-00-01','2999-01-01','2025-13-01','2025-01-01 24:55',
    '关于2025年8月1日会议的通知','09-03']) expect(normalizePublicationDate(raw)).toBeNull()
  expect(normalizePublicationDate('2000年2月29日')).toBe('2000-02-29')
  expect(normalizePublicationDate('发布日期：2025/9/3 19:30:48')).toBe('2025-09-03')
  expect(normalizePublicationDate('2025-09-03T19:30:00Z')).toBe('2025-09-04')
  expect(normalizePublicationDate('2025-09-03T00:30:00+09:00')).toBe('2025-09-02')
})

it('深圳仅展开唯一绑定的两位年，保留无年份原值', () => {
  const listDate = { raw: '26-09-03', uniquelyBound: true }
  const allow = { allowTwoDigitYear: true }
  expect(resolvePublicationDate({ listDate, ...allow }).dateEvidence).toEqual([
    { source: 'list_row', raw: listDate.raw, normalized: '2026-09-03', twoDigitYearExpanded: true },
  ])
  for (const input of [{ listDate }, { listDate: listDate.raw, ...allow },
    { listDate: { ...listDate, uniquelyBound: false }, ...allow }]) expect(resolvePublicationDate(input).publishedAt).toBeNull()
  expect(resolvePublicationDate({ listDate: '09-03', ...allow }).dateEvidence[0]).toEqual({
    source: 'list_row', raw: '09-03', normalized: null,
  })
})

it('识别单个日期字段开头的发文日期、公开日期和时间标签', () => {
  for (const label of ['发文日期', '公开日期', '时间']) {
    expect(normalizePublicationDate(' ' + label + ' ： 2026/9/2 ')).toBe('2026-09-02')
    expect(normalizePublicationDate('会议' + label + '：2026-09-02')).toBeNull()
    expect(normalizePublicationDate(label + '：2026-09-02 另行通知')).toBeNull()
  }
})

it('详情优先、缺失时回落到该文章列表行、冲突显式返回', () => {
  expect(resolvePublicationDate({ listDate: '2025-03-03' }).publishedAt).toBe('2025-03-03')
  expect(resolvePublicationDate({ detailSource: 'detail_body', detailDate: '2025-03-02', listDate: '2025-03-03' }))
    .toMatchObject({ publishedAt: '2025-03-02', dateConflict: { listDate: '2025-03-03', detailDate: '2025-03-02' },
      dateEvidence: [{ source: 'detail_body' }, { source: 'list_row' }] })
})

it('保留嵌套段落与换行，仅从已定位正文判断纯图', () => {
  const html = '<nav>列表</nav><div>第一<b>段</b><p>第二 段<br>三</p>四<div>五</div></div><ul><li>六</li></ul><style>忽略</style><script>忽略</script>'
  expect(extractExcerptParagraphs(html)).toEqual(['第一段','第二 段','三','四','五','六'])
  expect(extractExcerptParagraphs('<p>甲🙂<br>第三段</p>', 4, 4)).toEqual(['甲🙂','第三'])
  expect(extractExcerptParagraphs(html, 2)).toHaveLength(2)
  expect(isMediaOnly('<nav>首页</nav><p><img src="policy.jpg"></p>')).toBe(true)
  for (const other of ['', '<p>文字<img src="p.jpg"></p>','<nav><img></nav>']) expect(isMediaOnly(other)).toBe(false)
})

it('extractBodyParagraphs 完整提取长正文且清理噪声，同时保持节选截断与全适配器一致', async () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) => `第${i + 1}段：${'住建政策正文内容'.repeat(12)}`)
  const bodyInner = `<nav>面包屑</nav><script>var noise = 1;</script><style>.x{}</style>`
    + paragraphs.map(p => `<p>${p}</p>`).join('')
    + `<div hidden>隐藏说明</div><footer>页脚版权</footer>`
  expect(extractExcerptParagraphs(bodyInner)).toHaveLength(6)
  expect(extractExcerptParagraphs(bodyInner).join('').length).toBeLessThanOrEqual(700)
  expect(extractBodyParagraphs(bodyInner)).toEqual(paragraphs)
  expect(extractBodyParagraphs('<p>甲🙂<br>第三段</p>', 4, 4)).toEqual(['甲🙂', '第三'])
  expect(extractBodyParagraphs('<p>一</p>'.repeat(401))).toEqual(Array(400).fill('一'))
  expect(extractBodyParagraphs('<p>' + '🙂'.repeat(40_001) + '</p>')).toEqual(['🙂'.repeat(40_000)])

  // 验证正交分类常量及 AI 层重导出完整无重
  expect(docTypes).toEqual(['政策法规', '标准规范', '项目与试点', '监管与许可', '行业动态', '公共服务'])
  expect(docStages).toEqual(['征求意见', '官方解读', '常规发布'])
  expect(coreTracks).toHaveLength(8)
  expect(generalDomains).toHaveLength(6)
  expect(domainTags).toEqual([...coreTracks, ...generalDomains])
  expect(new Set(domainTags).size).toBe(14)
  expect(articleTiers).toEqual(['L0', 'L1', 'L2'])

  // 验证三套适配器底座（住建部 / 京津 / 沪苏等 htmlColumn）均同时产出完整 bodyParagraphs 与 6 段 excerptParagraphs
  const mohurdCol = sources.find(s => s.sourceId === 'official-mohurd')!.columns[0]
  const mohurdRes = await mohurd.collectColumn(mohurdCol, {
    maxPages: 1,
    async fetchHtml(url) {
      if (url === mohurdCol.entryUrl) {
        return {
          url,
          html: `<script url="/api-gateway/jpaas-publish-server/front/page/build/unit" queryData="{'parseType':'bulidstatic','webId':'w','tplSetId':'t','pageType':'column','tagId':'g','pageId':'p'}"></script>`,
        }
      }
      return { url, html: `<meta name="PubDate" content="2026-12-10"><div class="editorContent-box"><div class="editor-content">${bodyInner}</div></div>` }
    },
    async fetchJson<T>(url: string) {
      return { url, data: { code: '200', data: { html: '<div class="page-content"><ul><li class="date"><a class="fl" href="/art/1.html">标题</a><span class="date-info">2026-12-10</span></li></ul></div>' } } as T }
    },
  })
  expect(mohurdRes.articles[0].excerptParagraphs).toHaveLength(6)
  expect(mohurdRes.articles[0].bodyParagraphs).toEqual(paragraphs)

  const bjCol = sources.find(s => s.sourceId === 'official-beijing')!.columns.find(c => c.enabled)!
  const bjDetailUrl = new URL('/bjjs/xxgk/1234567890/index.shtml', bjCol.entryUrl).href
  const bjCtx: AdapterContext = {
    maxPages: 1,
    async fetchHtml(url) {
      if (url === bjCol.entryUrl) {
        return { url, html: `<ul class="ej_ulList zcwj"><li><a href="${bjDetailUrl}" istitle title="北京通知">北京通知</a><span class="time">2026-12-10</span></li></ul>` }
      }
      return { url, html: `<meta name="PubDate" content="2026-12-10"><div id="Zoom">${bodyInner}</div>` }
    },
    async fetchJson() { throw new Error('unexpected') },
  }
  const bjRes = await beijing.collectColumn(bjCol, bjCtx)
  expect(bjRes.articles[0].excerptParagraphs).toHaveLength(6)
  expect(bjRes.articles[0].bodyParagraphs).toEqual(paragraphs)

  const shCol = sources.find(s => s.sourceId === 'official-shanghai')!.columns[0]
  const shDetailUrl = new URL('/jsgl/20261210/doc.html', shCol.entryUrl).href
  const shRes = await shanghai.collectColumn(shCol, {
    maxPages: 1,
    async fetchHtml(url) {
      if (url === shCol.entryUrl) {
        return { url, html: `<ul class="zzwj-list"><li><a href="${shDetailUrl}">上海通知</a><p class="clearfix"><span class="col-sm-3">2026-12-10</span></p></li></ul>` }
      }
      return { url, html: `<meta name="PubDate" content="2026-12-10"><h2 id="ivs_title">上海通知</h2><div id="ivs_content">${bodyInner}</div>` }
    },
    async fetchJson() { throw new Error('unexpected') },
  })
  expect(shRes.articles[0].excerptParagraphs).toHaveLength(6)
  expect(shRes.articles[0].bodyParagraphs).toEqual(paragraphs)

  const szCol = sources.find(s => s.sourceId === 'official-suzhou')!.columns[0]
  const szDetailUrl = new URL('/szszjj/tzgg/202612/att.shtml', szCol.entryUrl).href
  const szRes = await suzhou.collectColumn(szCol, {
    maxPages: 1,
    async fetchHtml(url) {
      if (url === szCol.entryUrl) {
        return { url, html: `<ul class="ewb-list"><li class="ewb-list-node"><a href="${szDetailUrl}" title="纯附件通知">纯附件通知</a><span class="ewb-list-date">2026-12-10</span></li></ul>` }
      }
      return { url, html: `<meta name="PubDate" content="2026-12-10"><div id="zoom"><a href="files/notice.pdf" title="通知.pdf"></a></div>` }
    },
    async fetchJson() { throw new Error('unexpected') },
  })
  expect(szRes.articles[0].bodyParagraphs).toEqual([])
  expect(szRes.articles[0].excerptParagraphs).toHaveLength(1)
})

it('保留全量附件、原始业务参数和更好的名字，排除越权域、正文与分享页', () => {
  const base = 'https://a.gov.cn/news/123.html'
  const extensions = ['pdf','doc','docx','xls','xlsx','ppt','pptx','zip','rar','7z','wps','ofd']
  const anchors = extensions.map(ext => '<a href="./notice.' + ext + '">材料 ' + ext + '</a>').join('')
  const extras = Array.from({length: 18}, (_, i) => '<a href="/downfile?id=' + i + '">表 ' + i + '</a>').join('')
  const html = anchors + extras
    + '<a href="/get?id=3&area=1">下载</a><a href="/get?area=1&id=3#here">附件三：工程清单</a>'
    + '<script>document.write(\'<a href="/P02001.docx">CMS 材料</a>\')</script>'
    + '<script>var hasFJ=\'<a href="//files.a.gov.cn/P02002.xlsx">CMS 台账</a>\';</script>'
    + '<script>document.write(\'<a href="\' + path + \'">附件</a>\')</script>'
    + '<a href="https://evil.org/a.pdf">外链</a><a href="/share?id=8">下载</a>'
    + '<a href="javascript:void(0)">附件</a><a href="12345.shtml">附件说明</a>'
    + '<nav><a href="/nav.pdf">菜单</a></nav>'
    + '<a href="/cms_files/picture/01.jpg"><img src="/cms_files/picture/small.jpg"></a>'
  const result = extractAttachments(html, base, ['a.gov.cn'])
  expect(result.attachments).toHaveLength(33)
  expect(result.attachments).toContainEqual({ name: '附件三：工程清单', url: 'https://a.gov.cn/get?id=3&area=1' })
  expect(result.attachments.slice(-2).map(a => a.name)).toEqual(['CMS 材料','CMS 台账'])
  expect(result.rejected).toHaveLength(4)
})

it('无后缀直链保留下载属性证据，文件编号可被同 URL 的清晰名称补全', () => {
  const html = '<a download href="/get?id=7">材料清单</a><a href="/F123.pdf"></a>'
    + '<a href="/F123.pdf#read">巡查登记表</a><a href="/article/7">下载说明</a>'
  expect(extractAttachments(html, 'https://a.gov.cn/', ['a.gov.cn'])).toEqual({
    attachments: [
      { name: '附件：材料清单', url: 'https://a.gov.cn/get?id=7' },
      { name: '巡查登记表', url: 'https://a.gov.cn/F123.pdf' },
    ],
    rejected: [{ url: 'https://a.gov.cn/article/7', reason: '栏目或正文页' }],
  })
})

it('住建部下载端点仅接受白名单目标，拦截外域、普通中转入口和嵌套中转路径', () => {
  const base = 'https://www.mohurd.gov.cn/'
  const endpoint = '/api-gateway/jpaas-web-server/front/document/download'
  const query = (target: string) => '?fileUrl=' + encodeURIComponent(target)
  const targets = [
    'https://www.mohurd.gov.cn/files/form.pdf', '//files.mohurd.gov.cn/forms/list.pdf',
    'https://other.invalid/form.pdf', '//other.invalid/form.pdf', 'https://www.mohurd.gov.cn/redirect/form.pdf',
    '//files.mohurd.gov.cn/share/form.pdf', 'https://www.mohurd.gov.cn/proxy?to=1',
    encodeURIComponent('https://other.invalid/form.pdf'), 'https://www.mohurd.gov.cn/download?fileUrl=//other.invalid/form.pdf',
  ]
  const urls = targets.map(t => endpoint + query(t))
  urls[0] += '&fileName=form.pdf'
  urls.push('/open' + query(targets[0]), '/proxy/download' + query(targets[0]))
  const html = urls.map(u => '<a href="' + u.replaceAll('&', '&amp;') + '">下载</a>').join('')
  const {attachments, rejected} = extractAttachments(html, base, ['mohurd.gov.cn'])
  expect(attachments.map(a => a.url)).toEqual(urls.slice(0,2).map(u => new URL(u, base).href))
  expect(rejected.map(r => r.reason)).toEqual(Array(urls.length - 2).fill('分享或中转地址'))
})

it('优先清晰锚点，用 fileName 或 filename 补全通用下载文字及空名称', () => {
  const base = 'https://a.gov.cn/'
  const filename = '通知附件.pdf'
  const urls = ['', '下载', 'download', 'downfile.jsp', '项目补充说明'].map((label,i) => {
    const param = i % 2 ? 'filename' : 'fileName'
    return '<a href="/downfile.jsp?id=' + i + '&amp;' + param + '=' + encodeURIComponent(encodeURIComponent(filename)) + '">' + label + '</a>'
  })
  expect(extractAttachments(urls.join(''), base, ['a.gov.cn']).attachments.map(a => a.name))
    .toEqual([filename, filename, filename, filename, '项目补充说明'])
})

it('双模式配置只接受明确的布尔字符串，缺省为零模型', async () => {
  const {isModelCallsEnabled} = await import('../../src/shared/config.js')
  expect(isModelCallsEnabled({})).toBe(false)
  expect(isModelCallsEnabled({MODEL_CALLS_ENABLED:'false'})).toBe(false)
  expect(isModelCallsEnabled({MODEL_CALLS_ENABLED:'true'})).toBe(true)
  for (const mode of ['', '1', 'TRUE']) expect(() => isModelCallsEnabled({MODEL_CALLS_ENABLED:mode})).toThrow()
})
