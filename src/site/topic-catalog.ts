import { housingTopics } from './housing-topics.js'
import { cityTopics } from './city-topics.js'
import { buildingTopics } from './building-topics.js'
import { marketTopics } from './market-topics.js'
import type { TopicRule } from './topic-rule.js'

export const catalog: TopicRule[] = [...housingTopics,...buildingTopics,...cityTopics,...marketTopics]

export function field(id: number) {
  if (id < 20) return '住房与房地产'
  if (id < 29) return '智能建造'
  if (id < 35 || id === 40) return '住宅品质与节能'
  if (id < 50) return '消防与施工安全'
  if (id < 60) return '城市更新与社区'
  if (id < 70) return '城乡建设与市政'
  return '建筑市场与审批'
}
