import { execFileSync } from 'node:child_process'
import { lookup } from 'node:dns'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { get as httpsGet } from 'node:https'
import type { LookupFunction } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import iconv from 'iconv-lite'
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished, vi, type Mock } from 'vitest'
import { isPublicAttachmentAddress, readAttachments } from '../../src/ai/attachments.js'
import { Budget } from '../../src/ai/budget.js'
import { AiClient } from '../../src/ai/client.js'
import { enrichArticle, type EnrichableArticle } from '../../src/ai/enrich.js'
import { isTransientAttachmentNote } from '../../src/shared/attachment-policy.js'
import { rosterText } from '../../src/shared/reading-policy.js'
import { article, minimalPdf } from './fixtures.js'

const { dnsAnswers } = vi.hoisted(() => ({ dnsAnswers: new Map<string, string[]>() }))
vi.mock('node:dns', () => ({ lookup: vi.fn((hostname, _options, callback) => {
  callback(null, (dnsAnswers.get(hostname) ?? ['127.0.0.1']).map(address => ({ address, family: 4 })))
}) }))
vi.mock('node:https', () => ({ get: vi.fn() }))

const file = (name: string, path = name) => ({ name, url: 'https://zfcjj.suzhou.gov.cn/files/' + path })
const withFiles = (...attachments: typeof article.attachments) => ({ ...article, attachments })
const scratch = async () => (await readdir(tmpdir())).filter(name => name.startsWith('construction-l2-')).sort()
const nativeGet = httpsGet as unknown as Mock<(url: URL, options: { lookup: LookupFunction; signal: AbortSignal; agent: false },
  callback: (response: ReturnType<typeof nativeResponse>) => void) => EventEmitter>
const nativeResponse = (statusCode: number, headers: Record<string, string> = {}, body = '') =>
  Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers })

it('名单与政策标准边界以及瞬时错误标记保持准确', () => {
  expect(isTransientAttachmentNote('下载或解析失败（http_5xx）')).toBe(true)
  expect(isTransientAttachmentNote('http_4xx too_large encrypted_pdf parse_error')).toBe(false)
  expect(rosterText('姓名\t单位\n张三\t建设单位')).toBe(true)
  expect(rosterText('关于公布绿色建材采信目录的公告')).toBe(true)
  expect(rosterText('发文机关\n文号\n附件：2026年度中标候选人名单\n1. 甲')).toBe(true)
  expect(rosterText('国家绿色建材推荐目录\n1. 甲\n2. 乙')).toBe(true)
  expect(rosterText('国家首批示范企业清单\n1. 甲')).toBe(true)
  expect(rosterText('9535 广州好房子评价标准\n1. 总则\n2. 术语\n3. 评价方法\n' + '产品清单用于说明。应当按照评价标准执行，不得降低基本规定要求。'.repeat(20))).toBe(false)
  expect(rosterText('10806 广西规程\n1. 总则\n2. 基本规定\n3. 适用范围\n' + '引用标准名录及相关技术要求。应当按照规程执行，不得擅自调整。'.repeat(20))).toBe(false)
  expect(rosterText('9347 郑州绿建查验清单附件1\n环境影响评价分类管理名录)\n' + '查验项目应按规定逐项记录并复核。'.repeat(20))).toBe(false)
  expect(rosterText('附件：项目清单\n1. 项目甲\n2. 项目乙')).toBe(true)
  expect(rosterText('建立产品清单\n姓名\t身份证号\n张三\t110101199001010000')).toBe(true)
  expect(rosterText('关于公布2026年度建筑企业名单的通知\n依据《条例》第一条规定，应当按要求接受监督。\n' + '1. 甲建设集团有限公司\n'.repeat(60))).toBe(true)
  expect(rosterText('附件1：2026年中标候选人名单（第一批）\n应当遵守规定\n' + '说明条款。'.repeat(120))).toBe(true)
})

it('5xx 与瞬时连接错误只重试一次，格式化空文本不误标扫描件', async () => {
  nativeResponses(nativeResponse(503), nativeResponse(503))
  const result = await readAttachments(withFiles(file('正文.txt')))
  expect(result.diagnostics?.map(x => x.code)).toContain('http_5xx')
  expect(nativeGet).toHaveBeenCalledTimes(2)

  const empty = vi.fn<typeof fetch>(async () => new Response(''))
  const text = await readAttachments(withFiles(file('正文.txt')), empty)
  expect(text.hadScanned).toBeFalsy()
  expect(text.attachmentNotes).toContain('暂无可提取的纯文本')
})

function nativeResponses(...responses: ReturnType<typeof nativeResponse>[]) {
  dnsAnswers.set('zfcjj.suzhou.gov.cn', ['8.8.8.8'])
  nativeGet.mockImplementation((url, { lookup, signal, agent }, callback) => {
    const req = new EventEmitter()
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(agent).toBe(false)
    queueMicrotask(() => lookup(url.hostname, { all: true }, error => {
      if (error) req.emit('error', error)
      else callback(responses.shift()!)
    }))
    return req
  })
}

beforeEach(() => {
  dnsAnswers.clear()
  vi.mocked(lookup).mockClear()
  nativeGet.mockReset().mockImplementation((url, { lookup }) => {
    const req = new EventEmitter()
    queueMicrotask(() => lookup(url.hostname, { all: true }, error => req.emit('error', error)))
    return req
  })
})
let scratchRoot: string
beforeAll(async () => {
  // 其他测试文件会并行运行精读，清理断言只观察本套件的目录。
  scratchRoot = await mkdtemp(join(tmpdir(), 'construction-attachment-tests-'))
  vi.stubEnv('TMPDIR', scratchRoot)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  if (scratchRoot) await rm(scratchRoot, { recursive: true, force: true })
})
const failFetch = () => vi.fn<typeof fetch>(async () => { throw new Error('未预期网络请求') })
const zip = (entries: Record<string, string>) => new Uint8Array(execFileSync('python3', ['-I', '-c',
  'import io,json,sys,zipfile; out=io.BytesIO(); z=zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED); [z.writestr(n,v) for n,v in json.load(sys.stdin).items()]; z.close(); sys.stdout.buffer.write(out.getvalue())'],
{ input: JSON.stringify(entries) }))

it('附件豁免下载条件，长正文只在有提示或本体文件时读取', async () => {
  const request = vi.fn<typeof fetch>(async () => new Response('公开内容'))
  const a = { ...withFiles(file('正文.txt')), title: '政策发布', bodyParagraphs: ['文'.repeat(500)] }
  expect((await readAttachments(a, request)).attachmentUsed).toBe(false)
  expect(request).not.toHaveBeenCalled()
  expect((await readAttachments({ ...a, bodyParagraphs: ['文'.repeat(499)] }, request)).attachmentUsed).toBe(true)
  expect((await readAttachments({ ...a, title: '全文见如下材料' }, request)).attachmentUsed).toBe(true)
  expect(request).toHaveBeenCalledTimes(2)
  const officeRequest = vi.fn<typeof fetch>(async () => new Response(minimalPdf(true)))
  expect((await readAttachments({ ...a, attachments: [file('本体.pdf')] }, officeRequest)).attachmentUsed).toBe(true)
})

it('拒绝非信源链接、私有地址、伪装主机、非默认端口和非直链，全部失败无出站请求', async () => {
  const urls = ['http://127.0.0.1/a.pdf', 'http://[::1]/a.pdf', 'https://offsite.example/a.pdf',
    'https://zfcjj.suzhou.gov.cn.bad.example/a.pdf', 'https://zfcjj.suzhou.gov.cn:8888/a.pdf',
    'https://zfcjj.suzhou.gov.cn/redirect?u=https://offsite.example/a.pdf']
  const request = failFetch(), before = await scratch()
  for (const url of urls) {
    expect(await readAttachments(withFiles({ name: '正文.pdf', url }), request)).toMatchObject({
      attachmentUsed: false, attachmentNotes: expect.stringContaining('白名单'),
    })
  }
  expect(request).not.toHaveBeenCalled()
  expect(await scratch()).toEqual(before)
  for (const ip of ['127.0.0.1', '0.0.0.0', '100.64.0.1', '169.254.169.254', '192.168.1.1', '::1',
    '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2002:7f00:1::']) expect(isPublicAttachmentAddress(ip)).toBe(false)
  expect(isPublicAttachmentAddress('8.8.8.8')).toBe(true)
  expect(isPublicAttachmentAddress('2606:4700::1111')).toBe(true)
})

it('官网域名被解析到私网时拦截实际连接，并销毁临时目录', async () => {
  const before = await scratch()
  expect(await readAttachments(withFiles(file('正文.txt')))).toMatchObject({
    attachmentUsed: false, attachmentNotes: expect.stringContaining('下载或解析失败'),
  })
  expect(lookup).toHaveBeenCalledWith('zfcjj.suzhou.gov.cn', expect.objectContaining({ all: true }), expect.any(Function))
  expect(await scratch()).toEqual(before)
})

it.each([301, 302, 303, 307, 308])('原生接受白名单内 %i，最多两次 GET，沿用同一超时并逐跳校验 DNS', async status => {
  const first = nativeResponse(status, { location: './intermediate.txt' })
  const second = nativeResponse(302, { location: 'https://zfcjj.suzhou.gov.cn/files/final.txt' })
  nativeResponses(first, second, nativeResponse(200, {}, '重定向后的公开政策'))
  expect(await readAttachments(withFiles(file('正文.txt')))).toMatchObject({
    attachmentUsed: true, attachmentText: expect.stringContaining('重定向后的公开政策'), attachmentNotes: null,
  })
  expect(nativeGet.mock.calls.map(([url]) => decodeURI(url.pathname))).toEqual(['/files/正文.txt', '/files/intermediate.txt', '/files/final.txt'])
  expect(new Set(nativeGet.mock.calls.map(([, options]) => options.signal)).size).toBe(1)
  expect(lookup).toHaveBeenCalledTimes(3)
  expect(first.destroyed && second.destroyed).toBe(true)
  expect(await scratch()).toEqual([])
})

it('同白名单一跳 302 成功，其他 3xx 即使带 Location 也不跟随', async () => {
  const headers = { location: './final.txt' }
  nativeResponses(nativeResponse(302, headers), nativeResponse(200, {}, '公开原文'), nativeResponse(304, headers))
  expect(await readAttachments(withFiles(file('正文.txt')))).toMatchObject({
    attachmentUsed: true, attachmentText: expect.stringContaining('公开原文'),
  })
  expect(nativeGet).toHaveBeenCalledTimes(2)
  expect(await readAttachments(withFiles(file('缓存.txt')))).toMatchObject({ attachmentUsed: false })
  expect(nativeGet).toHaveBeenCalledTimes(3)
  expect(await scratch()).toEqual([])
})

it.each([undefined, ' ', 'https://offsite.example/a.txt', 'ftp://zfcjj.suzhou.gov.cn/a.txt',
  'https://127.0.0.1/a.txt', 'https://198.18.1.2/a.txt', 'https://zfcjj.suzhou.gov.cn:8080/a.txt', './' + encodeURI('正文.txt') + '#again',
])('拒绝缺失、白名单外、非 HTTP、IP 或循环 Location：%s', async location => {
  const first = nativeResponse(302, location === undefined ? {} : { location })
  nativeResponses(first)
  expect(await readAttachments(withFiles(file('正文.txt')))).toMatchObject({ attachmentUsed: false })
  expect(first.destroyed).toBe(true)
  expect(nativeGet).toHaveBeenCalledOnce()
  expect(await scratch()).toEqual([])
})

it.each(['198.18.1.2', '127.0.0.1', '192.168.1.2'])('白名单内的重定向域有非公网 DNS 结果 %s 时拒绝', async address => {
  const first = nativeResponse(302, { location: 'https://files.suzhou.gov.cn/file.txt' })
  nativeResponses(first)
  dnsAnswers.set('files.suzhou.gov.cn', ['8.8.8.8', address])
  expect(await readAttachments({ ...withFiles(file('正文.txt')), allowedAttachmentHosts: [
    ...article.allowedAttachmentHosts, 'files.suzhou.gov.cn',
  ] })).toMatchObject({ attachmentUsed: false })
  expect(lookup).toHaveBeenLastCalledWith('files.suzhou.gov.cn', expect.objectContaining({ all: true }), expect.any(Function))
  expect(first.destroyed).toBe(true)
  expect(await scratch()).toEqual([])
})

it('在第三次重定向前停止，跳转后的文件仍受 20 MB 限制', async () => {
  const redirects = ['a', 'b', 'c'].map(name => nativeResponse(302, { location: './' + name + '.txt' }))
  nativeResponses(...redirects)
  expect(await readAttachments(withFiles(file('正文.txt')))).toMatchObject({ attachmentUsed: false })
  expect(nativeGet).toHaveBeenCalledTimes(3)
  expect(redirects.every(res => res.destroyed)).toBe(true)
  const oversized = nativeResponse(200, { 'content-length': '20971521' })
  nativeResponses(nativeResponse(302, { location: './large.txt' }), oversized)
  expect(await readAttachments(withFiles(file('正文.txt')))).toMatchObject({ attachmentUsed: false })
  expect(oversized.destroyed).toBe(true)
  expect(await scratch()).toEqual([])
})

it('连接在收到普通响应前关闭时失败并清理临时目录', async () => {
  const req = new EventEmitter()
  nativeGet.mockImplementation(() => {
    queueMicrotask(() => req.emit('close'))
    return req
  })
  expect(await readAttachments(withFiles(file('正文.txt')))).toMatchObject({ attachmentUsed: false })
  expect(await scratch()).toEqual([])
})

it.runIf(process.platform === 'darwin')('用 textutil 读取 RTF 原文并销毁临时目录', async () => {
  const before = await scratch()
  const request = vi.fn<typeof fetch>(async () => new Response('{\\rtf1\\ansi Public RTF attachment}'))
  expect(await readAttachments(withFiles(file('政策正文.rtf')), request)).toMatchObject({
    attachmentUsed: true, attachmentText: expect.stringContaining('Public RTF attachment'),
  })
  expect(await scratch()).toEqual(before)
})

it('拒绝重定向、超限声明及流式超限，取消读取并回收临时目录', async () => {
  const before = await scratch(), canceled = vi.fn()
  const oversized = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(50 * 1024 * 1024 + 1)) },
    cancel: canceled,
  })
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.redirect('http://127.0.0.1/private', 302))
    .mockResolvedValueOnce(new Response('small', { headers: { 'content-length': '52428801' } }))
    .mockResolvedValueOnce(new Response(oversized))
  const result = await readAttachments(withFiles(file('一.txt'), file('二.txt'), file('三.txt')), request)
  expect(result).toMatchObject({ attachmentUsed: false, attachmentText: '', attachmentNotes: expect.stringContaining('下载或解析失败') })
  expect(request).toHaveBeenCalledTimes(3)
  expect(request.mock.calls.every(([, options]) => options?.redirect === 'error' && options.signal instanceof AbortSignal)).toBe(true)
  expect(canceled).toHaveBeenCalledOnce()
  expect(await scratch()).toEqual(before)
})

it('优先主体文件至多三个，提纯 UTF-8、GBK 和 DOCX，清理全部临时文件', async () => {
  const before = await scratch()
  const fixtures = [
    new Response('UTF-8 政策原文'),
    new Response(new Uint8Array(iconv.encode('国标编号及实施日期，GBK', 'gbk'))),
    new Response(zip({ 'word/document.xml': '<w:document xmlns:w="urn:word"><w:p><w:r><w:t>技术</w:t><w:t>导则</w:t></w:r></w:p><w:p><w:r><w:t>条款正文</w:t></w:r></w:p></w:document>' })),
  ]
  const request = vi.fn<typeof fetch>(async () => {
    expect((await scratch()).filter(name => !before.includes(name))).toHaveLength(0)
    return fixtures.shift()!
  })
  const result = await readAttachments(withFiles(file('项目申报表.xlsx'), file('意见表.docx'), file('征求意见表.txt'), file('反馈表.xlsx'), file('方案.txt'), file('说明.csv'),
    file('技术导则.docx'), file('第四份.pdf')), request)
  expect(request.mock.calls.map(([url]) => decodeURIComponent(String(url)))).toEqual([
    file('方案.txt').url, file('说明.csv').url, file('技术导则.docx').url,
  ])
  expect(result.attachmentText).toContain('UTF-8 政策原文')
  expect(result.attachmentText).toContain('国标编号及实施日期，GBK')
  expect(result.attachmentText).toContain('技术导则\n条款正文')
  expect(result).toMatchObject({ attachmentUsed: true, attachmentNotes: expect.stringContaining('其余附件') })
  expect(await scratch()).toEqual(before)
})

it('提纯 XLSX 共享字符串、内联字符串和数值，限制附件合计 12000 字', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(zip({
    'xl/sharedStrings.xml': '<sst xmlns="urn:sheet"><si><r><t>申报</t></r><r><t>对象</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="urn:sheet"><sheetData><row><c t="s"><v>0</v></c><c t="inlineStr"><is><t>住宅</t></is></c><c><v>25</v></c></row></sheetData></worksheet>',
  }))).mockResolvedValueOnce(new Response('文'.repeat(35000)))
  const result = await readAttachments(withFiles(file('政策清单.xlsx'), file('补充条款.txt')), request)
  expect(result.attachmentText).toContain('申报对象\t住宅\t25')
  expect(result.attachmentText).toHaveLength(12_000)
  expect(result.attachmentNotes).toBe('附件《补充条款.txt》篇幅较长，本次仅提取节选，请查看官网附件。')
})

it('先保留短附件，再均分长附件的配额，并按原文件顺序输出', async () => {
  const before = await scratch()
  const short = '丙'.repeat(1000)
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('甲'.repeat(28_000)))
    .mockResolvedValueOnce(new Response('乙'.repeat(18_000))).mockResolvedValueOnce(new Response(short))
  const result = await readAttachments(withFiles(file('送审稿.txt'), file('征求意见稿.txt'), file('简明说明.txt')), request)
  const [first, second, third] = result.attachmentText.split('\n\n')
  const a = first.split('\n')[1], b = second.split('\n')[1]
  expect(result.attachmentText).toHaveLength(12_000)
  expect(first).toBe('附件《送审稿.txt》\n' + '甲'.repeat(a.length))
  expect(second).toBe('附件《征求意见稿.txt》\n' + '乙'.repeat(b.length))
  expect(third).toBe('附件《简明说明.txt》\n' + short)
  expect(a.length).toBeGreaterThan(5000)
  expect(Math.abs(a.length - b.length)).toBeLessThanOrEqual(1)
  expect(result.attachmentNotes?.match(/仅提取节选/g)).toHaveLength(2)
  expect(result.attachmentNotes).not.toContain('简明说明')
  expect(await scratch()).toEqual(before)
})

it('多份附件的总文本未超限时全部保留，不生成节选备注', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('文'.repeat(8000)))
    .mockResolvedValueOnce(new Response('补充正文'))
  const result = await readAttachments(withFiles(file('正式稿.txt'), file('补充.txt')), request)
  expect(result.attachmentText).toBe('附件《正式稿.txt》\n' + '文'.repeat(8000) + '\n\n附件《补充.txt》\n补充正文')
  expect(result.attachmentNotes).toBeNull()
})

it('原生提纯文字 PDF，不再直传空白扫描件 PDF 且给出客观提示', async () => {
  const before = await scratch(), scanned = minimalPdf(false, 25)
  const padded = new Uint8Array(15 * 1024 * 1024 + 1)
  padded.set(minimalPdf(false))
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(minimalPdf(true)))
    .mockResolvedValueOnce(new Response(scanned)).mockResolvedValueOnce(new Response(minimalPdf(false, 26)))
    .mockResolvedValueOnce(new Response(padded))
  const result = await readAttachments(withFiles(file('政策原文.pdf'), file('扫描.pdf'), file('超过25页.pdf')), request)
  expect(result).toMatchObject({
    attachmentUsed: true, attachmentText: expect.stringContaining('Public policy attachment'),
    inlinePdfs: [],
    attachmentNotes: expect.stringContaining('扫描.pdf'),
  })
  expect(await readAttachments(withFiles(file('超大扫描.pdf')), request)).toMatchObject({ attachmentUsed: false, inlinePdfs: [] })
  expect(await scratch()).toEqual(before)
})

it('损坏、加密和压缩包都给说明并清理，不下载压缩包', async () => {
  const before = await scratch(), dir = await mkdtemp(join(tmpdir(), 'construction-archive-fixture-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'word'))
  await writeFile(join(dir, 'word', 'document.xml'), '<document><p><t>加密示例</t></p></document>')
  const encrypted = execFileSync('zip', ['-q', '-P', 'synthetic-fixture', '-', 'word/document.xml'], { cwd: dir })
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('损坏的附件'))
    .mockResolvedValueOnce(new Response(new Uint8Array(encrypted)))
  const result = await readAttachments(withFiles(file('制度.zip'), file('损坏.pdf'), file('加密.docx')), request)
  expect(result.attachmentUsed).toBe(false)
  expect(result.attachmentNotes).toContain('制度.zip》为压缩包')
  expect(result.attachmentNotes).toContain('损坏.pdf》下载或解析失败')
  expect(result.attachmentNotes).toContain('加密.docx》下载或解析失败')
  expect(request).toHaveBeenCalledTimes(2)
  expect(await scratch()).toEqual(before)
})

it('B10/B01 回归：附件提取零磁盘写入、旧二进制 .doc/.wps 降级不落盘、粘连表头附件被 rosterText 拦截', async () => {
  const beforeFiles = await readdir(scratchRoot)
  const docReq = failFetch()
  const legacy = await readAttachments(withFiles(file('旧规范.doc'), file('旧公文.wps')), docReq)
  expect(legacy.attachmentUsed).toBe(false)
  expect(docReq).not.toHaveBeenCalled()
  expect(legacy.diagnostics?.map(d => d.code)).toEqual(['unsupported_format', 'unsupported_format'])
  expect(legacy.attachmentNotes).toContain('旧规范.doc')
  expect(legacy.attachmentNotes).toContain('旧公文.wps')

  const rosterHeaders = [
    '序号企业名称法定代表人\n1甲公司张三',
    '注册编号姓名企业名称\n粤123李四乙公司',
    '安许证号企业名称法定代表人\n鲁JZ001丙公司王五',
    '序号中标单位中标金额\n1丁公司500万元',
  ]
  for (const body of rosterHeaders) {
    const req = vi.fn<typeof fetch>(async () => new Response(body))
    const res = await readAttachments(withFiles(file('附件说明.txt')), req)
    expect(res.attachmentUsed, body).toBe(false)
    expect(res.hadRoster, body).toBe(true)
    expect(res.attachmentText, body).toBe('')
  }
  expect(await readdir(scratchRoot)).toEqual(beforeFiles)
})

it('B01/B07 第二轮回归：DOCX 分单元格表格按行保结构阻断 enrichArticle（0次模型请求）且拒绝 HTTPS→HTTP 重定向降级', async () => {
  // B01: 构造真实含 <w:tbl><w:tr><w:tc> 表格的 DOCX（同时覆盖直接文本与 <w:p><w:r><w:t> 嵌套格式）
  const docxCompact = zip({
    'word/document.xml': '<w:document xmlns:w="urn:word"><w:body>' +
      '<w:p><w:r><w:t>关于公布试点情况的通知</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc>序号</w:tc><w:tc>企业名称</w:tc><w:tc>法定代表人</w:tc></w:tr>' +
      '<w:tr><w:tc>1</w:tc><w:tc>甲建设集团</w:tc><w:tc>张三</w:tc></w:tr></w:tbl>' +
      '</w:body></w:document>',
  })
  const docxNested = zip({
    'word/document.xml': '<w:document xmlns:w="urn:word"><w:body>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>序号</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>企业名称</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>法定代表人</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>甲建设集团</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '</w:body></w:document>',
  })
  for (const bytes of [docxCompact, docxNested]) {
    const modelFetch = vi.fn<typeof fetch>(async () => { throw new Error('不应发起模型请求') })
    const attachFetch = vi.fn<typeof fetch>(async () => new Response(bytes))
    const candidate: EnrichableArticle = {
      ...article,
      title: '关于推进智能建造试点工作的通知',
      bodyParagraphs: ['详见附件。'],
      attachments: [file('试点情况.docx')],
      docType: '项目与试点', docStage: '常规发布', domainTags: ['智能建造'],
      importanceScore: 80, tier: 'L2', tierReason: '核心赛道直通', enrichmentHash: 'eh-docx-tbl',
    }
    const client = new AiClient(new Budget(3), { MODEL_CALLS_ENABLED: 'true', GOOGLE_API_KEY: 'fixture' }, modelFetch)
    expect(await enrichArticle(client, candidate, undefined, attachFetch)).toBeNull()
    expect(attachFetch).toHaveBeenCalledOnce()
    expect(modelFetch).not.toHaveBeenCalled()
  }

  // B07: HTTPS 附件 302 跳转同授权主机 HTTP 必须立即拒绝降级
  const downgrade = nativeResponse(302, { location: 'http://zfcjj.suzhou.gov.cn/files/downgraded.txt' })
  nativeResponses(downgrade)
  const downgradedRes = await readAttachments(withFiles(file('政策.txt')))
  expect(downgradedRes.attachmentUsed).toBe(false)
  expect(downgradedRes.diagnostics?.map(d => d.code)).toEqual(['redirect_rejected'])
  expect(downgrade.destroyed).toBe(true)
  expect(nativeGet).toHaveBeenCalledOnce()
})
