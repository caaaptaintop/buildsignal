import type { Pool } from 'pg'
import { transaction } from '../db/pool.js'
import { AiError, type Provider, type Task } from './types.js'

export interface Usage { prompt: number; completion: number }
export class Budget {
  exhausted = false
  calls = 0
  private spent = 0
  constructor(readonly cap: number, private readonly pool?: Pool, private readonly tokenCap = Infinity) {
    this.exhausted = cap === 0 || tokenCap === 0
  }

  async remainingCalls() {
    if (!this.pool) return Math.max(0, this.cap - this.calls)
    const day = "(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date"
    const { rows: [usage] } = await this.pool.query<{ used: number }>(
      `SELECT count(*)::integer AS used FROM llm_usage_ledger WHERE usage_date=${day}`)
    return Math.max(0, this.cap - Number(usage?.used ?? 0))
  }

  async reserve(task: Task, provider: Provider, model: string): Promise<number> {
    if (this.exhausted || this.calls >= this.cap) {
      this.exhausted = true
      throw new AiError('budget_exhausted')
    }
    if (!this.pool) {
      this.calls++
      this.exhausted = this.calls >= this.cap
      return this.calls
    }
    // 先提交预占再发 HTTP。进程意外退出时保留这一笔，每个备选请求也单独计数。
    const row = await transaction(this.pool, async db => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('construction_watch.m3.daily_budget'))")
      const day = "(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date"
      const { rows: [usage] } = await db.query(`SELECT count(*)::integer AS used,
        COALESCE(sum(prompt_tokens::bigint + completion_tokens),0) AS tokens, to_char(${day},'YYYY-MM-DD') AS day
        FROM llm_usage_ledger WHERE usage_date=${day}`)
      if (usage.used >= this.cap || Number(usage.tokens) >= this.tokenCap) return null
      const { rows: [entry] } = await db.query(`INSERT INTO llm_usage_ledger
        (usage_date, task_kind, provider, model, status, error_code) VALUES ($4,$1,$2,$3,'error','unfinished') RETURNING id`,
        [task, provider, model, usage.day])
      return { id: Number(entry.id), used: Number(usage.used) + 1, tokens: Number(usage.tokens) }
    })
    if (!row) { this.exhausted = true; throw new AiError('budget_exhausted') }
    this.calls++
    this.spent = row.tokens
    if (row.used >= this.cap) this.exhausted = true
    return row.id
  }

  async finish(id: number, usage: Usage, latency: number, error: string | null) {
    this.spent += usage.prompt + usage.completion
    if (this.spent >= this.tokenCap) this.exhausted = true
    if (this.pool) await this.pool.query(`UPDATE llm_usage_ledger SET prompt_tokens=$2,completion_tokens=$3,
      latency_ms=$4,status=$5,error_code=$6 WHERE id=$1`, [id, usage.prompt, usage.completion, latency, error ? 'error' : 'ok', error])
  }
}
