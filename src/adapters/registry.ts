import { existsSync } from 'node:fs'
import type { SourceAdapter, SourceId } from '../contracts/index.js'

const adapters = new Map<SourceId, SourceAdapter>()

export function registerAdapter(adapter: SourceAdapter) {
  if (adapters.has(adapter.sourceId) && adapters.get(adapter.sourceId) !== adapter) {
    throw new Error('信源适配器重复注册')
  }
  adapters.set(adapter.sourceId, adapter)
}

export const getAdapter = (sourceId: SourceId) => adapters.get(sourceId)
export const listAdapters = () => [...adapters.values()]

// Wave 2 模块默认导出 SourceAdapter。缺席与加载失败分别报告。
export async function loadAdapter(sourceId: SourceId): Promise<SourceAdapter | undefined> {
  if (!adapters.has(sourceId)) {
    const file = new URL('./' + sourceId.slice('official-'.length) + '.ts', import.meta.url)
    if (!existsSync(file)) return undefined
    const adapter: SourceAdapter = (await import(file.href)).default
    if (adapter?.sourceId !== sourceId || typeof adapter.collectColumn !== 'function') {
      throw new Error('适配器默认导出不符合 SourceAdapter')
    }
    registerAdapter(adapter)
  }
  return getAdapter(sourceId)
}
