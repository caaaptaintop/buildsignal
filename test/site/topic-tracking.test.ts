import { topicDirectory } from '../../src/site/topic-directory.js'
import { expect, it, vi } from 'vitest'
import type { PublicArticle } from '../../src/contracts/index.js'
import { catalog } from '../../src/site/topic-catalog.js'
import { organize } from '../../src/site/topic-tracking.js'

function article(id: number, title: string, sourceShortName = '广州住建', publishedAt = '2026-12-30', body = '') {
  return {id, sourceShortName, title, publishedAt, originalUrl:'https://example.gov.cn/'+id,
    bodyParagraphs:[body], excerptParagraphs:[], attachments:[]} as unknown as PublicArticle
}

it('跨年串联同一事项，保留不同专项，一份文件可同时用于当地进展与地区比较', () => {
  const rows = [
    article(1,'关于开展智能建造试点项目申报工作的通知','广州住建','2019-10-01'),
    article(2,'数字勘察技术试点项目申报'),
    article(3,'市智能建造项目评价指引（2.0版）'),
    article(4,'武汉市智能建造试点申报','武汉住建'),
    article(5,'智能家居项目评价'),
  ]
  const stories = organize(rows,catalog)
  expect(stories.find(t=>t.id===21)?.sections.map(s=>s.name)).toEqual(['试点项目','项目评价','数字勘察专项试点'])
  expect(stories.find(t=>t.id===22)?.sources.map(d=>d.id)).toEqual([3,4,1])
  expect(stories.every(t=>t.sources.every(d=>d.id!==5))).toBe(true)
})

it('保留省市工作通知，排除名单、公示及受限内容', () => {
  const a = '江苏省建筑业新技术应用工程'
  const [story] = organize([article(1,a+'申报通知','江苏住建'),article(2,a+'验收安排','苏州住建'),
    article(3,a+'项目名单公示','江苏住建'),{...article(4,a+'申报通知'),readingLimit:'personal'}],catalog)
  expect(story.sources.map(d=>d.id)).toEqual([1,2])
})

it('区分同批不同项目，来源变化后停用旧对照表与解说', () => {
  const rows = ['龙栖华府','伟城贤德瑞府'].map((project,i)=>article(i+1,'安居型商品房配售通告','深圳住建','2026-12-21',project))
  const [story] = organize(rows,catalog)
  expect(story.sections.map(s=>s.name)).toEqual(['伟城贤德瑞府','龙栖华府'])
  const versions = {1:story.revision}
  expect(organize([...rows].reverse(),catalog,versions)[0].table).toBeDefined()
  rows[1].bodyParagraphs = ['伟城贤德瑞府已调整']
  expect(organize(rows,catalog,versions)[0]).toMatchObject({verified:false,table:undefined,intro:''})
})

it('自动导读分清抽查和入企数量，跨地保留整改起算点并过滤受限稿',async()=>{
  const rows=[
    article(14,'关于建设工程质量检测机构抽查情况的通报','河南住建','2026-12-16',
      '本次共抽查检测机构66家，其中5家未能入企检查，实际入企检查61家；共下达整改通知书59份。'),
    article(13,'关于建设工程质量检测机构资质核查限期整改的通知','吉林住建','2026-11-30',
      '相关机构应当自本通知印发之日起3个月内完成整改，并申请资质重新核定。'),
    article(12,'印发建设工程质量检测实施细则的通知','广东住建','2017-06-01'),
    article(11,'关于建设工程质量检测资质管理的通知','广东住建','2019-06-01'),
    {...article(15,'关于工程质量检测的通知'),readingLimit:'personal' as const},
  ]
  vi.stubEnv('MODEL_CALLS_ENABLED','false')
  try {
    const {topics,byArticle}=await topicDirectory(rows)
    const t=topics.find(t=>t.title.startsWith('工程质量检测'))!
    expect(t.lead?.text).toContain('河南抽查检测机构66家，实际入企检查61家')
    expect(t.lead?.text).toContain('吉林要求相关机构自通知印发之日起3个月内完成整改')
    expect(byArticle.get(12)?.some(x=>x.id===t.id)).toBe(true)
    expect(byArticle.has(15)).toBe(false)
  } finally {vi.unstubAllEnvs()}
})

it('按废止条款补入异名旧文并在原文变化后撤下关联',async()=>{
  const old='佛山市关于加强自建房施工安全管理的通知'
  const rows=[
    article(20,'加强限额以下工程脚手架管理的通知','佛山住建','2026-12-21','全市新报备的限额以下工程新建、改建项目，一律禁止使用竹制脚手架。原《'+old+'》同时废止。'),
    article(21,'关于限额以下工程施工备案的通知','江苏住建','2026-09-01'),
    article(22,'印发限额以下工程安全管理办法的通知','江苏住建','2024-09-01'),
    article(23,'关于限额以下小型工程安全管理的通知','山西住建','2022-09-01'),
    article(24,old,'佛山住建','2016-10-30'),
  ]
  vi.stubEnv('MODEL_CALLS_ENABLED','false')
  try{
    const run=async()=> (await topicDirectory(rows)).topics.find(t=>t.title.startsWith('限额以下'))!
    const t=await run()
    expect(t.refs).toContainEqual({from:20,to:24,action:'废止'})
    expect(t.lead?.ids).toEqual([20,24])
    rows[0].bodyParagraphs=['全市新报备的限额以下工程新建、改建项目，一律禁止使用竹制脚手架。']
    expect((await run()).sources.some(s=>s.id===24)).toBe(false)
  }finally{vi.unstubAllEnvs()}
})
