interface EventMembers { title: string; ids: readonly number[] }

const name = (title: string) => title.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')

// 去掉版本标记和部委名，让“征求意见稿”“试行”与正式稿、转发件指向同一份文件。
export const documentName = (title: string) => name(title.normalize('NFKC')
  .replace(/\([^()]{0,8}(?:意见稿|试行|修订版?|修订稿|送审稿|草案|暂行|\d{4}年?版)\)/g, '')
  .replace(/^(?:省|市)住房(?:和)?城乡建设(?:厅|局|委员会)(?=关于)/, '')
  .replace(/^(?:国务院|中共中央|住房和?城乡建设部|国家)[^《》]*?(?=关于)/, ''))

export const eventRoles = [
  '中央原发', '标准发布', '公开征求意见', '官方解读', '省级转发', '地方落实', '意见反馈',
  '配套细则', '申报征集', '阶段公示', '办理结果', '政策发布', '落实通知', '关联发布',
  '市级转发', '工作部署', '延续执行', '修订发布', '政策废止', '相关报道',
] as const

// 文号只用于定位对应文件，引用过同一依据的发文不能据此互相合并。
export function documentNumbers(text: string) {
  const norm = text.normalize('NFKC').replace(/[ \t]/g, '')
  return [...norm.matchAll(/([一-龥]{1,10})[〔【\[]((?:19|20)\d{2})[〕】\]](\d{1,5})号/g)]
    .map(([, issuer, year, serial]) => issuer.replace(/^.*(?:文号|根据|依据|按照|参照|落实|转发|执行|详见)/, '') + '〔' + year + '〕' + serial + '号')
}

const document = /(?:通知|意见|办法|规定|条例|细则|规划|方案|标准|规范|导则|指南|规程|计划|措施|公告|决定|通告|预案|指引|基准|要点|制度|规则|定额)$/
export function documentNames(text: string) {
  const found = new Map<string, { key: string; title: string; year: number }>()
  const scan = (value: string) => {
    for (const m of value.matchAll(/《((?:[^《》]|《[^《》]*》)+)》(?:[（(][^（）()]{0,14}?[〔\[［](20\d\d)[〕\]］][^（）()]{0,8}号[）)])?/g)) {
      const key = documentName(m[1]), year = Number(m[2] ?? 0)
      if (key.length >= 6 && document.test(key) && (found.get(key)?.year ?? -1) < year) found.set(key, { key, title: m[1].trim(), year })
      if (m[1].includes('《')) scan(m[1])
    }
  }
  scan(text.replace(/[〈<]/g, '《').replace(/[〉>]/g, '》'))
  return [...found.values()]
}

function similarTitle(left: string, right: string) {
  const a = name(left), b = name(right)
  if (!a || !b) return false
  if (a.includes(b) || b.includes(a)) return true
  const pairs = (title: string) => {
    const chars = Array.from(title)
    return chars.slice(1).map((char, i) => chars[i] + char)
  }
  const leftPairs = pairs(a), rightPairs = pairs(b)
  const counts = new Map<string, number>()
  for (const pair of leftPairs) counts.set(pair, (counts.get(pair) ?? 0) + 1)
  let shared = 0
  for (const pair of rightPairs) {
    const count = counts.get(pair) ?? 0
    if (count) {
      counts.set(pair, count - 1)
      shared++
    }
  }
  return shared > 0 && shared * 10 >= (leftPairs.length + rightPairs.length) * 3
}

export function sameEvent(left: EventMembers, right: EventMembers) {
  const shared = left.ids.filter(id => right.ids.includes(id)).length
  // 成员少的组只共用一篇转发件时，题名写明同一份文件也算同一件事。
  if (shared === 1) return documentNames(left.title).some(a => documentNames(right.title).some(b => a.key === b.key))
  return shared >= 2 && (shared * 3 >= Math.min(left.ids.length, right.ids.length) * 2
    || similarTitle(left.title, right.title))
}

export function redundantEvents(groups: readonly (EventMembers & { id: number; latestPublishedAt: string })[]) {
  const kept: typeof groups[number][] = []
  const redundant = new Set<number>()
  for (const group of [...groups].sort((a, b) => b.ids.length - a.ids.length
    || b.latestPublishedAt.localeCompare(a.latestPublishedAt) || b.id - a.id)) {
    if (kept.some(candidate => sameEvent(candidate, group))) redundant.add(group.id)
    else kept.push(group)
  }
  return redundant
}
