import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// 多进程同时回收陈旧锁时，「读旧锁 → 删除 → wx」必须互斥。SQLite 的短事务由内核在崩溃时释放。
function guard<T>(path: string, fn: () => T) {
  const db = new DatabaseSync(path + '.guard')
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
    return fn()
  } finally { db.close() }
}

function isDead(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return false }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
}

export class LostLockError extends Error {}

export function acquireLock(path: string, slotKey: string | null, now = new Date(), maxAgeMs = 90 * 60_000) {
  mkdirSync(dirname(path), { recursive: true })
  const owner = JSON.stringify({ pid: process.pid, startedAt: now.toISOString(), slotKey, owner: randomUUID() })
  function owns() {
    try { return readFileSync(path, 'utf8') === owner }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }
  return guard(path, () => {
    try { writeFileSync(path, owner, { flag: 'wx', mode: 0o600 }) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const raw = readFileSync(path, 'utf8')
      let metadata
      try { metadata = JSON.parse(raw) } catch { /* 半写锁按文件时间回收。 */ }
      const since = Date.parse(metadata?.startedAt)
      const age = +now - (Number.isFinite(since) ? since : statSync(path).mtimeMs)
      if (!isDead(metadata?.pid) && age <= maxAgeMs) return null
      unlinkSync(path)
      writeFileSync(path, owner, { flag: 'wx', mode: 0o600 })
    }
    return {
      owned<T>(fn: () => T) {
        return guard(path, () => {
          if (!owns()) throw new LostLockError('本次发布锁已失效')
          return fn()
        })
      },
      release() {
        guard(path, () => {
          if (owns()) unlinkSync(path)
        })
      },
    }
  })
}
