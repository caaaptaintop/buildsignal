import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { hash } from './types.js'

const runStateScopeVersion = 'm4-1'
const leaseMs = 30 * 60_000
const retryDelays = [60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000]
const maxAttempts = 3

export class AiRunState {
  private readonly db: DatabaseSync
  private readonly scope: string

  constructor(env: NodeJS.ProcessEnv) {
    const dir = dirname(env.SCHEDULER_STATE_PATH ?? 'var/scheduler/state.json')
    const path = join(dir, 'ai-state.sqlite')
    this.scope = hash([env.DATABASE_URL ?? 'postgres://localhost:5432/construction_watch', runStateScopeVersion])
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    closeSync(openSync(path, 'a', 0o600))
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS cluster_input (scope TEXT PRIMARY KEY, fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS enrichment_attempt (
        scope TEXT NOT NULL, article TEXT NOT NULL, attempts INTEGER NOT NULL, retry_at INTEGER NOT NULL,
        PRIMARY KEY (scope, article)
      );`)
  }

  clusterFingerprint() {
    return this.db.prepare('SELECT fingerprint FROM cluster_input WHERE scope=?').get(this.scope)?.fingerprint
  }

  saveClusterFingerprint(fingerprint: string) {
    this.db.prepare(`INSERT INTO cluster_input VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET fingerprint=excluded.fingerprint`)
      .run(this.scope, fingerprint)
  }

  blockedEnrichments(now = Date.now()) {
    return this.db.prepare('SELECT article FROM enrichment_attempt WHERE scope=? AND (attempts>=? OR retry_at>?)')
      .all(this.scope, maxAttempts, now).map(row => String(row.article))
  }

  claimEnrichment(article: string, now = Date.now()): number | undefined {
    const lease = now + leaseMs
    const row = this.db.prepare(`INSERT INTO enrichment_attempt VALUES(?,?,1,?)
      ON CONFLICT(scope,article) DO UPDATE SET attempts=enrichment_attempt.attempts+1,retry_at=excluded.retry_at
      WHERE attempts<? AND retry_at<=? RETURNING retry_at`).get(this.scope, article, lease, maxAttempts, now)
    return row ? lease : undefined
  }

  finishEnrichment(article: string, lease: number, outcome: 'saved' | 'failed' | 'not_sent', now = Date.now()) {
    const where = 'WHERE scope=? AND article=? AND retry_at=?'
    if (outcome === 'saved') this.db.prepare('DELETE FROM enrichment_attempt ' + where).run(this.scope, article, lease)
    else if (outcome === 'failed') {
      const row = this.db.prepare('SELECT attempts FROM enrichment_attempt WHERE scope=? AND article=? AND retry_at=?')
        .get(this.scope, article, lease) as { attempts?: number } | undefined
      this.db.prepare('UPDATE enrichment_attempt SET retry_at=? ' + where)
        .run(now + retryDelays[Math.min(Math.max((row?.attempts ?? 1) - 1, 0), retryDelays.length - 1)], this.scope, article, lease)
    }
    else this.db.prepare('UPDATE enrichment_attempt SET attempts=attempts-1,retry_at=0 ' + where)
      .run(this.scope, article, lease)
  }

  close() { this.db.close() }
}
