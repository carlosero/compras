import pg from 'pg'
import { describeError } from './errors'

/**
 * The only door to the database. Production talks to Postgres through a
 * `pg` pool; the tests use PGlite behind the same interface.
 */
export interface Sql {
  /** One statement with `$1…` parameters. */
  query<R>(text: string, params?: readonly unknown[]): Promise<R[]>
  /** One or more statements without parameters (migrations). */
  exec(text: string): Promise<void>
  /** Runs `fn` on one connection between BEGIN and COMMIT; rolls back if it throws. */
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>
  close(): Promise<void>
}

type Queryable = Pick<pg.Pool, 'query'> | pg.PoolClient

function wrap(target: Queryable, pool: pg.Pool | null): Sql {
  return {
    async query<R>(text: string, params: readonly unknown[] = []) {
      const result = await target.query(text, [...params])
      return result.rows as R[]
    },
    async exec(text) {
      await target.query(text)
    },
    async transaction<T>(fn: (tx: Sql) => Promise<T>) {
      if (!pool) throw new Error('Nested transactions are not supported')
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await fn(wrap(client, null))
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },
    async close() {
      if (pool) await pool.end()
    },
  }
}

/** A small connection pool (5) to the database in DATABASE_URL. */
export function connect(connectionString: string): Sql {
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  })
  // An idle connection can drop (for example, when Postgres restarts): the
  // pool replaces it, but without a listener the error would crash the process.
  pool.on('error', (error) => {
    console.error('Se cayó una conexión inactiva con Postgres:', describeError(error))
  })
  return wrap(pool, pool)
}

/** Resolves when the database answers `SELECT 1` within `timeoutMs`. */
export async function ping(sql: Sql, timeoutMs = 3_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Postgres no respondió a tiempo')), timeoutMs)
  })
  try {
    await Promise.race([sql.query('SELECT 1'), timeout])
  } finally {
    clearTimeout(timer)
  }
}
