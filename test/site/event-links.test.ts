import { expect, it } from 'vitest'
import type { PublicArticle, PublicEventCluster } from '../../src/contracts/index.js'
import { eventRole, linkEvents } from '../../src/site/event-links.js'

const article = (id: number, sourceId: string, publishedAt: string, title: string, body = '', more: Partial<PublicArticle> = {}) => ({
  id, sourceId, publishedAt, title, originalUrl: `https://example.gov.cn/${id}.html`, attachments: [],
  bodyParagraphs: body ? [body] : [], excerptParagraphs: [], bodyStatus: 'ok', ...more }) as unknown as PublicArticle
const cluster = (id: number, title: string, ids: number[], latestPublishedAt: string): PublicEventCluster => ({
  id, title, summary: '摘要', tags: [], importanceScore: 80, sourceCount: 2, articleCount: ids.length, latestPublishedAt,
  members: ids.map(articleId => ({ articleId, role: '发布' })) })
const mohurd = 'official-mohurd', plan = '《历史文化名城与历史建筑保护传承“十五五”规划》'
const ids = (groups: PublicEventCluster[]) => groups.map(c => c.members.map(m => m.articleId))

it('只共用一篇转发件的两个归组合为一组，旧网址指向新组', () => {
  const articles = [article(11, mohurd, '2026-10-20', `关于印发${plan}的通知`), article(12, 'official-foshan', '2026-10-30', `住建部发布${plan}`),
    article(13, mohurd, '2026-11-06', '摸清家底 应保尽保')]
  const { clusters, moved } = linkEvents(articles, [cluster(8, `${plan}印发`, [11, 12], '2026-10-30'),
    cluster(14, `${plan}发布与解读`, [12, 13], '2026-11-06')], '2026-12-23')
  expect(ids(clusters)).toEqual([[11, 12, 13]])
  expect(clusters[0]).toMatchObject({ id: 14, sourceCount: 2, articleCount: 3, latestPublishedAt: '2026-11-06' })
  expect(moved.get(8)).toBe(14)
  expect(moved.get(1_000_011)).toBe(14)
})

it('按文件名连上落实、征求意见与正文引用，排除受限文章', () => {
  const file = '《关于完善商品住房销售制度的通知》'
  const { clusters } = linkEvents([
    article(1, mohurd, '2026-09-01', '住房城乡建设部关于完善商品住房销售制度的通知'),
    article(2, 'official-wuhan', '2026-10-01', `关于贯彻落实${file}的实施意见`),
    article(3, 'official-wenzhou', '2026-10-09', '关于公开征求《关于贯彻落实〈关于完善商品住房销售制度的通知〉的实施意见（征求意见稿）》意见的公告'),
    article(4, 'official-shaanxi', '2026-11-01', '关于加强项目管理的意见', `依据${file}（建房〔2026〕5号）制定。`),
    article(5, 'official-xian', '2026-11-02', `${file}落实名单`, '', { readingLimit: 'roster' }),
  ], [], '2026-12-23')
  expect(ids(clusters)).toEqual([[1, 2, 3, 4]])
  expect(clusters[0]).toMatchObject({ id: 1_000_001, title: '商品住房销售制度改革' })
})

it('排除各地同名通知与例行引用，保留长期没有更新的原文和解读', () => {
  const cite = (id: number, source: string, text: string) => article(id, source, '2026-11-01', `工作动态${id}`, text)
  const { clusters, moved } = linkEvents([
    article(1, 'official-xian', '2026-02-01', '关于做好建筑施工安全生产工作的通知'),
    article(2, 'official-wuhan', '2026-11-01', '关于做好建筑施工安全生产工作的通知'),
    cite(3, 'official-xian', '落实《住房城乡建设事业高质量发展规划》（建综〔2026〕1号）。'),
    cite(4, 'official-wuhan', '落实《住房城乡建设事业高质量发展规划》（建综〔2026〕1号）。'),
    cite(5, 'official-xian', '根据《关于加强工程质量检测管理的通知》（建质〔2023〕1号）。'),
    cite(6, 'official-wuhan', '根据《关于加强工程质量检测管理的通知》（建质〔2023〕1号）。'),
    article(7, 'official-xian', '2026-01-05', '关于印发《西安市城市更新实施办法》的通知'),
    article(8, 'official-xian', '2026-01-06', '《西安市城市更新实施办法》政策解读'),
  ], [], '2026-12-23')
  expect(ids(clusters)).toEqual([[7, 8]])
  expect(moved.has(1_000_007)).toBe(false)
})

it('长期法规与通用标准的各地例行引用不成组；修订与专项行动仍可归组', () => {
  const regulation = '《建设工程质量管理条例》'
  const { clusters } = linkEvents([
    article(1, 'official-xian', '2026-11-01', `关于学习宣传${regulation}的通知`),
    article(2, 'official-wuhan', '2026-11-05', `关于贯彻${regulation}做好质量月工作的通知`),
  ], [], '2026-12-23')
  expect(clusters).toEqual([])
  const { clusters: revised } = linkEvents([
    article(3, 'official-xian', '2026-11-01', `关于${regulation}修订的说明`),
    article(4, 'official-wuhan', '2026-11-05', `关于开展${regulation}专项行动的通知`),
  ], [], '2026-12-23')
  expect(ids(revised)).toEqual([[3, 4]])
})

it('文件归组按标题推断成员角色、继承高频领域标签并合成事实脉络', () => {
  const file = '《关于完善商品住房销售制度的通知》'
  const decision = (importanceScore: number, domainTags: string[]) => ({ decision: { docType: '政策法规', docStage: '常规发布',
    coreTracks: [], domainTags, importanceScore, tier: 'L1', tierReason: 'x', lowConfidence: false, provider: 'p', model: 'm', decidedAt: '2026-09-01T00:00:00Z' } }) as unknown as Partial<PublicArticle>
  const { clusters } = linkEvents([
    article(1, mohurd, '2026-09-01', '住房城乡建设部关于完善商品住房销售制度的通知', '本通知自公布之日起施行。', decision(88, ['房地产管理'])),
    article(2, 'official-hubei', '2026-09-10', `关于转发${file}的通知`, '', { sourceName: '湖北省住房和城乡建设厅', ...decision(60, ['房地产管理', '住房保障']) }),
    article(3, 'official-wuhan', '2026-10-01', `关于贯彻落实${file}的实施意见`, '', decision(60, ['房地产管理'])),
    article(4, 'official-wenzhou', '2026-10-09', `${file}政策解读`, '', decision(50, ['住房保障'])),
  ], [], '2026-12-23')
  expect(clusters).toHaveLength(1)
  const [group] = clusters
  expect(group.members.map(m => m.role)).toEqual(['中央原发', '省级转发', '地方落实', '官方解读'])
  expect(group.tags).toEqual(['房地产管理', '住房保障'])
  expect(group.importanceScore).toBe(Math.min(100, 88 + 4 * 3 + 8))
  expect(group.summary).toBe('本通知自公布之日起施行。')
  expect(group.members.every(m => m.role !== '关联发布')).toBe(true)
})

it('N09: 不把常规业务办理通知误判为办理结果，不把印发学习宣传方案误判为新发条例', () => {
  expect(eventRole(article(21, 'official-wuhan', '2026-11-01', '关于办理施工许可的通知'))).toBe('关联发布')
  expect(eventRole(article(22, 'official-wuhan', '2026-11-01', '关于省政协第123号提案办理结果的答复'))).toBe('办理结果')
  expect(eventRole(article(23, 'official-wuhan', '2026-11-01', '关于某项目竣工验收结果的公告'))).toBe('办理结果')
  const regulation = '《建设工程质量管理条例》'
  const { clusters } = linkEvents([
    article(31, 'official-xian', '2026-11-01', `关于印发${regulation}学习宣传方案的通知`),
    article(32, 'official-wuhan', '2026-11-05', `关于印发${regulation}贯彻工作方案的通知`),
  ], [], '2026-12-23')
  expect(clusters).toEqual([])
})

it('按文号找回多年前的上位文件，不把同序号不同机关和仅有共同依据的稿件归入', () => {
  const { clusters } = linkEvents([
    article(1, mohurd, '2014-01-01', '关于发展新型墙体材料的通知', '建科〔2014〕28号'),
    article(2, 'official-xian', '2026-11-02', '关于保温墙体材料的实施意见', '依据建科［2014］28号制定。'),
    article(3, 'official-wuhan', '2026-11-03', '关于施工许可的实施意见', '依据鄂建科〔2014〕28号执行。'),
    article(4, 'official-wuhan', '2026-11-04', '关于执业资格的实施意见', '依据鄂建科〔2014〕28号执行。'),
  ], [])
  expect(ids(clusters)).toEqual([[1, 2]])
})

it('同名办法的征求意见、反馈、发布、续期和解读按时间归组，独立细则与自己的解读在一起', () => {
  const row = (id: number, title: string, body = '') => article(id, 'official-wuhan', '202' + id + '-03-04', title, body)
  const { clusters } = linkEvents([
    row(5, '《关于继续实施武汉市建筑节能管理办法的通知》解读'),
    row(4, '关于继续实施武汉市建筑节能管理办法的通知'),
    row(1, '关于《武汉市建筑节能管理办法（征求意见稿）》意见采纳情况的公示'),
    row(2, '关于印发武汉市建筑节能管理办法的通知'),
    row(0, '公开征求《武汉市建筑节能管理办法（征求意见稿）》意见的公告'),
    row(6, '关于印发武汉市建筑节能申报细则的通知', '根据《武汉市建筑节能管理办法》制定。'),
    row(7, '《武汉市建筑节能申报细则》解读', '根据《武汉市建筑节能管理办法》制定。'),
  ], [])
  expect(ids(clusters)).toEqual([[0, 1, 2, 4, 5], [6, 7]])
  expect(clusters[0].title).toBe('《武汉市建筑节能管理办法》')
  expect(clusters[0].members.map(m => m.role)).toEqual(['公开征求意见', '意见反馈', '政策发布', '延续执行', '官方解读'])
})

it('同一批次跨年办理保留在一起，区分不同批次、年度和地方', () => {
  const {clusters} = linkEvents([
    article(1, 'official-wuhan', '2023-03-01', '关于2023年度第一批新型建筑示范项目申报的通知'),
    article(2, 'official-wuhan', '2025-11-01', '关于2023年度第一批新型建筑示范项目验收的通知'),
    article(3, 'official-wuhan', '2025-12-01', '关于2023年度第二批新型建筑示范项目验收的通知'),
    article(4, 'official-wuhan', '2026-01-01', '关于2024年度第一批新型建筑示范项目验收的通知'),
    article(5, 'official-xian', '2026-01-01', '关于2023年度第一批新型建筑示范项目验收的通知'),
  ], [])
  expect(ids(clusters)).toEqual([[1, 2]])
})

it('新稿即使不在样稿中也按事项归入，受限名单不参与', () => {
  const {clusters} = linkEvents([
    article(1, 'official-xian', '2020-01-01', '关于开展绿色建筑标识认定工作的通知'),
    article(2, 'official-wuhan', '2027-01-01', '武汉市二星级绿色建筑标识认定公告'),
    article(3, 'official-wuhan', '2027-01-02', '武汉市绿色建筑设计标准'),
    article(4, 'official-wuhan', '2027-01-03', '绿色建筑标识名单', '', {readingLimit:'roster'}),
  ], [])
  expect(ids(clusters)).toEqual([[1, 2]])
  expect(clusters[0].title).toBe('绿色建筑标识认定')
})

it('模型重复分组取并集，保留各自独有的进展', () => {
  const rows = [1, 2, 3, 4].map(id => article(id, id % 2 ? mohurd : 'official-xian', '2026-01-01', '进展' + id))
  const {clusters, moved} = linkEvents(rows, [
    cluster(11, '项目申报', [1, 2, 3], '2026-01-01'),
    cluster(12, '项目评审', [2, 3, 4], '2026-01-01'),
  ])
  expect(ids(clusters)[0].sort()).toEqual([1, 2, 3, 4])
  expect(moved.get(11)).toBe(12)
})
