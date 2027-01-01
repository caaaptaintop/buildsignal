import { expect, it, vi } from 'vitest'
import type { PublicArticle } from '../../src/contracts/index.js'
import { Budget } from '../../src/ai/budget.js'
import { AiClient } from '../../src/ai/client.js'
import { enrichArticle, type EnrichableArticle } from '../../src/ai/enrich.js'
import { applyLimit, policyBody, publicInput, readingScope, rosterText, titleClassification } from '../../src/shared/reading-policy.js'

const substantiveClauses = [
  '一、适用范围与推广要求：各市住房城乡建设主管部门应当将目录内智能建造与绿色建筑新技术纳入工程设计审查和施工质量安全监督重点，鼓励政府投资工程和大型公共建筑优先采用成熟适用工艺装备，严禁在新建项目中使用已明令淘汰的落后技术。',
  '二、动态调整与监督管理：各级主管部门要建立季度调度和动态评估机制，按要求组织示范应用并每半年报送实施成效，对存在质量安全隐患或弄虚作假的技术项目及时清出推广目录。',
]

it('titleClassification 补全 CIM/城市信息模型/数字孪生 与 四新/新技术/推广应用目录 规则并去重截断至3项', () => {
  expect(titleClassification('关于加快城市信息模型（CIM）基础平台建设推进数字孪生城市发展的通知')).toEqual({
    docType: '行业动态', domainTags: ['BIM与数字住建'],
  })
  expect(titleClassification('关于发布《2026年建筑业“四新”技术推广目录》的通知')).toEqual({
    docType: '项目与试点', domainTags: ['建筑科技项目'],
  })
  expect(titleClassification('关于发布2026年智能建造绿色建筑新技术应用目录的公告')).toEqual({
    docType: '项目与试点', domainTags: ['智能建造', '绿色建筑', '建筑科技项目'],
  })
  expect(titleClassification('关于发布智能建造、绿色建筑、装配式建筑新技术推广目录的通知').domainTags).toEqual([
    '智能建造', '绿色建筑', '建筑工业化',
  ])
  expect(titleClassification('关于开展建筑业新技术推广目录应用示范的通知')).toEqual({
    docType: '项目与试点', domainTags: ['建筑科技项目'],
  })
})

it('纯技术目录/案例推广管理通知含>=120字实质条款且无名单表头与隐私时放行 policy，并剥离附带清单段与附件', () => {
  const catalogNotice = {
    title: '关于发布《2026年智能建造新技术推广目录》并加强应用管理的通知',
    bodyParagraphs: [
      ...substantiveClauses,
      '附件：1. 2026年智能建造新技术推广目录清单',
    ],
    attachments: [{ name: '2026年智能建造新技术推广目录.xlsx', url: 'https://example.gov.cn/catalog.xlsx' }],
  }
  expect(readingScope(catalogNotice)).toBe('policy')
  const safe = publicInput(catalogNotice)
  expect(safe).toBeDefined()
  expect(safe!.attachments).toEqual([])
  expect(safe!.bodyParagraphs).toEqual(substantiveClauses)

  const caseNotice = {
    title: '关于印发《城市更新典型案例集》并组织推广应用的通知',
    bodyParagraphs: [
      '一、各地住房城乡建设部门应当结合老旧小区改造和城市更新项目实际，组织设计、施工及运维单位开展典型案例学习借鉴与复制推广，把成熟技术路径纳入年度重点工作和质量安全督导范围。',
      '二、各市要实行动态跟踪与考核评价机制，严格落实责任分工，每季度报送典型案例应用成效和工程实施进展，严禁搞形式主义和虚假申报。',
      '附表：案例索引表',
    ],
    attachments: [{ name: '典型案例汇编.pdf', url: 'https://example.gov.cn/cases.pdf' }],
  }
  expect(readingScope(caseNotice)).toBe('policy')
  expect(publicInput(caseNotice)).toMatchObject({
    attachments: [],
    bodyParagraphs: caseNotice.bodyParagraphs.slice(0, 2),
  })
})

it('严格拦截个人名单、混合名单、企业名单表头、人员注册/安许/中标/资质流水与纯图解', () => {
  const blockedCases = [
    // 1. 个人名单与注册人员名单（即便附带长管理条款）
    {
      title: '关于公布2026年第12批二级建造师初始注册人员名单的公告',
      bodyParagraphs: substantiveClauses,
      expected: 'personal',
    },
    {
      title: '关于2026年智能建造新技术推广目录及评审专家名单的通知',
      bodyParagraphs: substantiveClauses,
      expected: 'personal',
    },
    // 2. 混合名单：技术目录标题 + 含个人表头/隐私/个人附件
    {
      title: '关于发布《2026年建筑业新技术推广目录》并加强应用管理的通知',
      bodyParagraphs: [...substantiveClauses, '姓名\t工作单位\t职称', '张三\t某建设集团\t高工'],
      expected: 'personal',
    },
    {
      title: '关于发布《2026年建筑业新技术推广目录》并加强应用管理的通知',
      bodyParagraphs: [...substantiveClauses, '身份证号：110101199001011234。'],
      expected: 'personal',
    },
    {
      title: '关于发布《2026年建筑业新技术推广目录》并加强应用管理的通知',
      bodyParagraphs: [...substantiveClauses, '联系人手机号：13800138000。'],
      expected: 'roster',
    },
    {
      title: '关于发布《2026年建筑业新技术推广目录》并加强应用管理的通知',
      bodyParagraphs: substantiveClauses,
      attachments: [{ name: '2026年评审专家名单.xlsx', url: 'https://example.gov.cn/experts.xlsx' }],
      expected: 'personal',
    },
    // 3. 含企业/项目名单表头的混合目录
    {
      title: '关于发布《2026年建筑业新技术推广目录》并加强应用管理的通知',
      bodyParagraphs: [...substantiveClauses, '序号\t企业名称\t资质等级\t所在地区', '1\t甲公司\t特级\t南京'],
      expected: 'roster',
    },
    // 4. 短正文纯目录壳子（<120字实质规范条款）
    {
      title: '关于发布《2026年建筑业新技术推广目录》的通知',
      bodyParagraphs: ['现将2026年建筑业新技术推广目录予以公布，请各地结合实际组织应用。'],
      expected: 'roster',
    },
    // 5. 安许 / 中标 / 资质 / 拟入选公示流水
    {
      title: '关于2026年第46批建筑施工企业安全生产许可证核准名单的公示',
      bodyParagraphs: substantiveClauses,
      expected: 'roster',
    },
    {
      title: '关于某市政工程施工中标结果公告',
      bodyParagraphs: substantiveClauses,
      expected: 'roster',
    },
    {
      title: '关于2026年第8批建设工程企业资质审查意见的公示',
      bodyParagraphs: substantiveClauses,
      expected: 'roster',
    },
    {
      title: '关于2026年建筑业新技术推广目录拟入选项目的公示',
      bodyParagraphs: substantiveClauses,
      expected: 'roster',
    },
    // 6. 纯图解严禁进入精读
    {
      title: '一图读懂｜2026年智能建造新技术推广目录',
      bodyStatus: 'media_only',
      bodyParagraphs: substantiveClauses,
      expected: 'image',
    },
  ]

  for (const item of blockedCases) {
    expect(readingScope(item), item.title).toBe(item.expected)
    expect(publicInput(item), item.title).toBeUndefined()
  }
})

it('policyBody 截断企业名单表头，applyLimit 清除基于名单附件的历史精读', () => {
  expect(policyBody([
    '一、各单位应当严格执行技术应用监督管理要求。',
    '序号\t企业名称\t所在地区',
    '1\t甲建设公司\t苏州',
  ])).toEqual(['一、各单位应当严格执行技术应用监督管理要求。'])

  const article = {
    id: 99, sourceId: 'official-suzhou', sourceName: '苏州', sourceShortName: '苏州',
    columnId: 'notices', columnName: '通知公告',
    title: '关于发布《2026年智能建造新技术推广目录》并加强应用管理的通知',
    publisher: '市住建局', originalUrl: 'https://zfcjj.suzhou.gov.cn/99',
    publishedAt: '2026-12-10', collectedAt: '2026-12-10T00:00:00.000Z',
    excerptParagraphs: substantiveClauses, bodyParagraphs: substantiveClauses,
    bodyStatus: 'ok',
    attachments: [{ name: '2026年入选企业名单.xlsx', url: 'https://zfcjj.suzhou.gov.cn/list.xlsx' }],
    decision: {
      docType: '项目与试点', docStage: '常规发布', coreTracks: ['智能建造'], domainTags: ['智能建造'],
      importanceScore: 78, tier: 'L2', tierReason: '核心赛道直通', lowConfidence: false,
      provider: 'gemini', model: 'gemini-decision-1', decidedAt: '2026-12-10T00:00:00.000Z',
    },
    ai: {
      summary: '旧附件精读', keyPoints: ['一', '二'], tags: ['智能建造'],
      importanceScore: 78, importanceReason: 'x', eventTopicKey: null,
      attachmentUsed: true, attachmentNotes: null,
      provider: 'gemini', model: 'gemini-3.8-flash', enrichedAt: '2026-12-10T00:00:00.000Z',
    },
  } as PublicArticle
  applyLimit(article)
  expect(article.ai).toBeUndefined()
  expect(article.decision?.tier).toBe('L1')
})

it('B01 回归：显式 readingLimit=roster、粘连/换序表头与名单标题截断端到端拒绝进入 enrichArticle', async () => {
  // 1. 显式 readingLimit='roster' 优先于 substantiveNotice 政策例外
  expect(readingScope({
    title: '关于发布《2026年智能建造新技术推广目录》并加强应用管理的通知',
    readingLimit: 'roster',
    bodyParagraphs: substantiveClauses,
  })).toBe('roster')

  // 2. policyBody 命中名单标题时立即截断其后全部行（防止放过下方姓名行）
  expect(policyBody([
    '一、各地应当严格落实推广管理要求。',
    '入选企业及负责人名单',
    '1. 甲建设集团 张三',
    '2. 乙工程公司 李四',
  ])).toEqual(['一、各地应当严格落实推广管理要求。'])

  // 3. Astra 实测 4 个无分隔符粘连表头 + 列序变化，正文与附件均 100% 拦截，且 enrichArticle 零模型请求
  const gluedHeaders = [
    '序号企业名称法定代表人',
    '注册编号姓名企业名称',
    '安许证号企业名称法定代表人',
    '序号中标单位中标金额',
    '法定代表人\t企业名称\t安许证号',
  ]
  const fetch = vi.fn<typeof globalThis.fetch>(async () => { throw new Error('不应发起模型请求') })
  const client = new AiClient(new Budget(5), { MODEL_CALLS_ENABLED: 'true', GOOGLE_API_KEY: 'fixture' }, fetch)

  for (const header of gluedHeaders) {
    expect(rosterText(header), header).toBe(true)
    const candidate: EnrichableArticle = {
      id: 201, sourceId: 'official-suzhou', publisher: '市住建局',
      title: '关于发布《2026年智能建造新技术推广目录》并加强应用管理的通知',
      publishedAt: '2026-12-10',
      bodyParagraphs: [...substantiveClauses, header, '1 甲公司 张三'],
      attachments: [], allowedAttachmentHosts: [], contentHash: 'h-glued',
      docType: '项目与试点', docStage: '常规发布', domainTags: ['智能建造'],
      importanceScore: 80, tier: 'L2', tierReason: '核心赛道直通', enrichmentHash: 'eh-glued',
    }
    expect(publicInput(candidate), header).toBeUndefined()
    expect(await enrichArticle(client, candidate, undefined, fetch)).toBeNull()
  }
  expect(fetch).not.toHaveBeenCalled()
})
