import type { Sql } from './sql'

/**
 * Schema migrations, applied in order. The list only grows: never edit one
 * that is already deployed, add a new one at the end.
 */
export const MIGRATIONS: readonly string[] = [
  // 1 · pgcrypto: crypt() and gen_salt() let the owner reset a password from psql.
  'CREATE EXTENSION IF NOT EXISTS pgcrypto;',
]

// Any constant works: it only has to be the same in every copy of the app.
const MIGRATION_LOCK = 51_240_417

/**
 * Brings the schema up to date in one transaction. The advisory lock makes a
 * second container (during a deployment both can be up) wait for the first.
 * Returns how many migrations it applied.
 */
export async function migrate(sql: Sql): Promise<number> {
  return sql.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK])
    await tx.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version     integer PRIMARY KEY,
         applied_at  timestamptz NOT NULL DEFAULT now()
       )`,
    )
    const [row] = await tx.query<{ version: number | null }>(
      'SELECT max(version) AS version FROM schema_migrations',
    )
    const current = row?.version ?? 0
    for (let version = current; version < MIGRATIONS.length; version++) {
      await tx.exec(MIGRATIONS[version] as string)
      await tx.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version + 1])
    }
    return Math.max(0, MIGRATIONS.length - current)
  })
}
