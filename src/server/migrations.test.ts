import { describe, expect, it } from 'vitest'
import { MIGRATIONS, migrate } from './migrations'
import { emptyDatabase, makeTestDatabase, pgliteSql } from './test-helpers'

/** Building a database from nothing is the slow part of the tests; on CI it gets time. */
const FROM_SCRATCH_MS = 30_000

describe('migrate', () => {
  it(
    'builds an empty database from scratch and records every migration',
    async () => {
      const sql = pgliteSql(await emptyDatabase())
      try {
        expect(await migrate(sql)).toBe(MIGRATIONS.length)
        const rows = await sql.query<{ version: number }>(
          'SELECT version FROM schema_migrations ORDER BY version',
        )
        expect(rows.map((row) => row.version)).toEqual(MIGRATIONS.map((_, index) => index + 1))
      } finally {
        await sql.close()
      }
    },
    FROM_SCRATCH_MS,
  )

  it('applies nothing the second time', async () => {
    const sql = await makeTestDatabase()
    expect(await migrate(sql)).toBe(0)
    expect(await migrate(sql)).toBe(0)
  })

  it('leaves pgcrypto ready for resetting passwords from psql', async () => {
    const sql = await makeTestDatabase()
    const [row] = await sql.query<{ ok: boolean }>(
      "SELECT crypt('una-clave', h) = h AS ok FROM (SELECT crypt('una-clave', gen_salt('bf', 4)) AS h) s",
    )
    expect(row?.ok).toBe(true)
  })

  it('rolls back a migration that fails, leaving the schema as it was', async () => {
    const sql = await makeTestDatabase()
    await expect(
      sql.transaction(async (tx) => {
        await tx.exec('CREATE TABLE half_done (id integer)')
        await tx.exec('SELECT * FROM table_that_does_not_exist')
      }),
    ).rejects.toThrow()
    const [row] = await sql.query<{ exists: boolean }>(
      "SELECT to_regclass('half_done') IS NOT NULL AS exists",
    )
    expect(row?.exists).toBe(false)
  })
})
