import {restoreBulletins} from './known-empty.js'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { readConfig } from '../shared/config.js'
import { createPool, transaction } from './pool.js'
import { syncWhitelist } from './whitelist.js'

export async function migrate(pool: pg.Pool) {
  await transaction(pool, migrateClient)
}

export async function migrateClient(client: pg.PoolClient) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('construction_watch.migrate'))")
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)')
    for (const [version, filename] of [
      [1, '0001_init.sql'],
      [2, '0002_m3_ai.sql'],
      [3, '0003_first_seen_at.sql'],
      [4, '0004_decisions_and_fulltext.sql'],
      [5, '0005_body_blocks.sql'],
      [6, '0006_public_view_enabled_columns.sql'],
      [7, '0007_ai_holds.sql'],
      [8, '0008_local_editions.sql'],
      [9, '0009_public_service.sql'],
      [10, '0010_collection_repairs.sql'],
    ] as const) {
      if ((await client.query('SELECT 1 FROM schema_migrations WHERE version=$1', [version])).rowCount) continue
      const sql = await readFile(new URL('../../db/migrations/' + filename, import.meta.url), 'utf8')
      await client.query(sql)
      if(version===10)await restoreBulletins(client)
      await client.query('INSERT INTO schema_migrations VALUES ($1)', [version])
    }
    await syncWhitelist(client)
}

async function main() {
  const url = new URL(readConfig().databaseUrl)
  const pool = createPool()
  try {
    try { await pool.query('SELECT 1') }
    catch (error) {
      if ((error as pg.DatabaseError).code !== '3D000' || url.pathname !== '/construction_watch'
        || !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw error
      url.pathname = '/postgres'
      const admin = new pg.Pool({ connectionString: url.href })
      try { await admin.query('CREATE DATABASE construction_watch') }
      catch (createError) {
        if (!['42P04','23505'].includes((createError as pg.DatabaseError).code ?? '')) throw createError
      } finally { await admin.end() }
    }
    await migrate(pool)
    console.log('迁移 0001–0010 和栏目白名单同步完成')
  } finally { await pool.end() }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error('数据库迁移失败', error?.code ?? '请检查本地配置'); process.exitCode = 1 })
}
