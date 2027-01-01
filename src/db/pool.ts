import pg from 'pg'
import { readConfig } from '../shared/config.js'

export function createPool() {
  return new pg.Pool({ connectionString: readConfig().databaseUrl })
}

export async function transaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>, readOnly = false) {
  const client = await pool.connect()
  try {
    await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}
