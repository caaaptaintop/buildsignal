import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import type { PublicArticle } from '../../src/contracts/index.js'
import { distinct, sameDocuments } from '../../src/site/same-document.js'

const article = (id: number, sourceId: string, publishedAt: string, title: string, body: string[], more: Partial<PublicArticle> = {}) => ({
  id, sourceId, publishedAt, title, originalUrl: `https://example.gov.cn/${id}.html`, attachments: [],
  bodyParagraphs: body, excerptParagraphs: [], bodyStatus: 'ok', ...more }) as unknown as PublicArticle
const policy = Array.from({ length: 6 }, (_, i) => `第${i + 1}条 各地应当建立城市体检工作机制，按年度开展评估并公开结果，问题清单纳入城市更新项目库统筹实施。`)

it('部委原发与地方原样转发保守合并，带独立报送/期限/奖补/处罚/文号或附件冲突的转发件严禁合并', () => {
  const original = article(1, 'official-mohurd', '2026-11-01', '住房城乡建设部关于印发《城市体检工作导则（2026年版）》的通知', policy, {
    attachments: [{ name: '城市体检工作导则（2026年版）.pdf', url: 'https://www.mohurd.gov.cn/1.pdf' }],
  })
  const cover = article(2, 'official-jiangsu', '2026-11-08', '关于转发《住房城乡建设部关于印发〈城市体检工作导则（2026年版）〉的通知》的通知',
    ['各设区市住房城乡建设局：', '现将《城市体检工作导则（2026年版）》转发给你们，请结合实际认真贯彻执行。'], {
      attachments: [{ name: '城市体检工作导则（2026年版）.pdf', url: 'https://example.gov.cn/2.pdf' }],
    })
  const full = article(3, 'official-hubei', '2026-11-10', '转发住房城乡建设部关于印发《城市体检工作导则（2026年版）》的通知', ['各市州：', ...policy])
  const implementing = article(4, 'official-wuhan', '2026-11-12', '关于转发并落实《城市体检工作导则（2026年版）》的实施方案', ['各区：'])
  const own = article(5, 'official-xian', '2026-11-12', '关于转发《城市体检工作导则（2026年版）》的通知',
    ['各区县：', ...Array.from({ length: 6 }, (_, i) => `第${i + 1}项 本市结合老旧小区改造安排专项资金，由区政府牵头完成摸底、立项、招标和竣工验收工作。`)])
  const late = article(6, 'official-shaanxi', '2027-06-01', '关于转发《城市体检工作导则（2026年版）》的通知', ['各市：', '请遵照执行。'])
  // Astra B11 复现样例：短按语附带独立截止日期、报送清单与取消补助条款，严禁隐藏。
  const deadlineSubsidy = article(7, 'official-henan', '2026-11-09', '关于转发《住房城乡建设部关于印发〈城市体检工作导则（2026年版）〉的通知》的通知',
    ['现将导则转发给你们，请各区于12月8日前报送清单，逾期取消补助。'])
  // 长正文抄录原文，但在段首附加独立报送期限条款，仍严禁合并。
  const verbatimWithExtra = article(8, 'official-sichuan', '2026-11-09', '关于转发《城市体检工作导则（2026年版）》的通知',
    ['各市州：现将导则转发给你们，请于12月15日前上报考核台账。', ...policy])
  // 带本地附加表格附件，与原文存在实质附件冲突，严禁合并。
  const extraAttachment = article(9, 'official-shandong', '2026-11-09', '关于转发《城市体检工作导则（2026年版）》的通知',
    ['各市：', '现将《城市体检工作导则（2026年版）》转发给你们，请认真贯彻执行。'], {
      attachments: [{ name: '本市年度任务分工表.xlsx', url: 'https://example.gov.cn/9.xlsx' }],
    })
  // 附带本地文号与罚款条款，严禁合并。
  const localDocNo = article(10, 'official-anhui', '2026-11-09', '关于转发《城市体检工作导则（2026年版）》的通知',
    ['现将《城市体检工作导则（2026年版）》转发给你们，按皖建函〔2026〕88号同步执行。'])
  // Astra B11 第二轮绕过反例 (a)：把地方报送/取消补助要求追加在很长的原文同段末尾，整段相似度仍 >75%，仍严禁合并。
  const longOrig = article(11, 'official-mohurd', '2026-11-02', '住房城乡建设部关于印发《建筑市场信用评价规则（2026年版）》的通知', [policy.join('')])
  const tailAppended = article(12, 'official-zhejiang', '2026-11-09', '关于转发《建筑市场信用评价规则（2026年版）》的通知',
    [policy.join('') + '请各区于12月8日前报送清单，逾期取消补助。'])
  // Astra B11 第二轮绕过反例 (b)：地方附件文件名包含原文件名前缀（非精确相等），仍判附件冲突严禁合并。
  const prefixedAtt = article(13, 'official-fujian', '2026-11-09', '关于转发《城市体检工作导则（2026年版）》的通知',
    ['各市：', '现将《城市体检工作导则（2026年版）》转发给你们，请认真贯彻执行。'], {
      attachments: [{ name: '城市体检工作导则（2026年版）本市年度任务分工表.xlsx', url: 'https://example.gov.cn/13.xlsx' }],
    })
  const all = [original, cover, full, implementing, own, late, deadlineSubsidy, verbatimWithExtra, extraAttachment, localDocNo, longOrig, tailAppended, prefixedAtt]
  const groups = sameDocuments(all)
  expect(groups.get(1)?.map(a => a.id)).toEqual([1, 2, 3])
  for (const id of [4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) expect(groups.has(id)).toBe(false)
  expect(distinct(all, groups).map(a => a.id)).toEqual([1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
})

it('检索支持指定日期、近 N 天与按重要度排序', async () => {
  const code = await readFile(new URL('../../src/site/search.js', import.meta.url), 'utf8')
  const row = (id: number, publishedAt: string, tier: string | null, isPriority = false) => ({ id, title: 't' + id, publisher: '', sourceName: '',
    sourceShortName: '', sourceId: 's', publishedAt, docType: null, docStage: null, coreTracks: [], domainTags: [], tier, hasAiSummary: false,
    attachmentCount: 0, isPriority })
  const rows = [row(1, '2026-12-20', 'L1'), row(2, '2026-12-18', 'L2', true), row(3, '2026-12-18', null), row(4, '2026-11-01', 'L2')]
  const search = runInNewContext(code + '\nprepareSearch(rows)', { rows })
  const idsOf = (list: { id: number }[]) => list.map(r => r.id)
  expect(idsOf(search([], { date: '2026-12-18' }, {}))).toEqual([2, 3])
  expect(idsOf(search([], { since: '2026-12-14' }, {}))).toEqual([1, 2, 3])
  expect(idsOf(search([], { sort: 'importance' }, {}))).toEqual([2, 4, 1, 3])
  const shift = runInNewContext(code + '\ndayShift')
  expect(shift('2026-12-20', -6)).toBe('2026-12-14')
})

it('月历仅保留干净的可用日报日期与月份跳转，不暴露补录文案且不写无效 aria-disabled，主题按钮固定可访问名称并处理搜索失焦', async () => {
  const code = await readFile(new URL('../../src/site/site.js', import.meta.url), 'utf8')
  expect(code).not.toContain('aria-disabled')
  expect(code).not.toMatch(/supplements|补录|calendar-badge|supplementOnly|with-badges/)
  expect(code).toContain('选择日报月份')
  expect(code).toContain('Object.keys(data.dates')
  expect(code).toContain('aria-pressed')
  expect(code).not.toContain("themeToggle.setAttribute('aria-label'")
  expect(code).toContain("searchForm.addEventListener('focusout'")
})
