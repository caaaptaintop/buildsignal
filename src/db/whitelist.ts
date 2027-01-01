import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { sources } from '../sources/whitelist.js'

export async function syncWhitelist(client: PoolClient) {
  // 仅接受已复核的整份清单。先固定快照，避免 await 期间被筛选或修改。
  const manifest = structuredClone(sources)
  const keys = manifest.flatMap(s => s.columns.map(c => [
    s.sourceId,
    c.sourceId,
    c.columnId,
    c.enabled,
    c.entryUrl,
    [...c.allowedHosts].sort(),
    [...c.allowedAttachmentHosts].sort(),
    [...s.allowedHosts].sort(),
    [...s.allowedAttachmentHosts].sort(),
    [...(c.allowedExactPostUrls ?? [])].sort(),
    c.listEndpoint ?? null,
  ])).sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[2]).localeCompare(String(b[2])))
  if (manifest.length !== 50 || createHash('sha256').update(JSON.stringify(keys)).digest('hex')
    !== '8a36bbdfe266fa99f3af82b7590bb9945dc839848d37c823fa5bf22610fa376e') {
    throw new Error('栏目白名单不完整或变更未经核准')
  }
  // SAVEPOINT 在事务外会失败，必须先于任何写入。
  await client.query('SAVEPOINT whitelist_sync')
  await client.query(`INSERT INTO sources (source_id, name, short_name, home_url, allowed_hosts, allowed_attachment_hosts)
    SELECT t.source_id, t.name, t.short_name, t.home_url,
      ARRAY(SELECT jsonb_array_elements_text(t.allowed_hosts)),
      ARRAY(SELECT jsonb_array_elements_text(t.allowed_attachment_hosts))
    FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::jsonb[])
      AS t(source_id, name, short_name, home_url, allowed_hosts, allowed_attachment_hosts)
    ON CONFLICT (source_id) DO UPDATE SET
      name = excluded.name,
      short_name = excluded.short_name,
      home_url = excluded.home_url,
      allowed_hosts = excluded.allowed_hosts,
      allowed_attachment_hosts = excluded.allowed_attachment_hosts`, [
    manifest.map(s => s.sourceId),
    manifest.map(s => s.name),
    manifest.map(s => s.shortName),
    manifest.map(s => s.homeUrl),
    manifest.map(s => JSON.stringify(s.allowedHosts)),
    manifest.map(s => JSON.stringify(s.allowedAttachmentHosts)),
  ])
  const allColumns = manifest.flatMap(s => s.columns)
  await client.query(`INSERT INTO source_columns (source_id, column_id, name, entry_url, enabled)
    SELECT t.source_id, t.column_id, t.name, t.entry_url, t.enabled
    FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::boolean[])
      AS t(source_id, column_id, name, entry_url, enabled)
    ON CONFLICT (source_id, column_id) DO UPDATE SET
      name = excluded.name,
      entry_url = excluded.entry_url,
      enabled = excluded.enabled`, [
    allColumns.map(c => c.sourceId),
    allColumns.map(c => c.columnId),
    allColumns.map(c => c.name),
    allColumns.map(c => c.entryUrl),
    allColumns.map(c => c.enabled),
  ])
  await client.query(`UPDATE source_columns sc
    SET enabled = false
    WHERE sc.enabled
      AND sc.source_id = ANY($1::text[])
      AND NOT EXISTS (
        SELECT 1
        FROM unnest($2::text[], $3::text[]) AS active(source_id, column_id)
        WHERE active.source_id = sc.source_id AND active.column_id = sc.column_id
      )`, [
    manifest.map(s => s.sourceId),
    allColumns.map(c => c.sourceId),
    allColumns.map(c => c.columnId),
  ])
  await client.query('RELEASE SAVEPOINT whitelist_sync')
}
