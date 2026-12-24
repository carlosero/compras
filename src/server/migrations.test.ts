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

  it(
    'turns what is bought into the first purchases, with its date',
    async () => {
      const sql = pgliteSql(await emptyDatabase())
      try {
        // As production was before the purchases; its days cannot depend on the session's zone.
        await migrate(sql, MIGRATIONS.slice(0, 6))
        await sql.exec("SET TIME ZONE 'America/New_York'")
        const [user] = await sql.query<{ id: string }>(
          `INSERT INTO users (email, password_hash) VALUES ('ana@example.com', '$2b$04$x')
           RETURNING id`,
        )
        const [list] = await sql.query<{ id: string }>(
          'INSERT INTO lists (user_id) VALUES ($1) RETURNING id',
          [user?.id],
        )
        const [bought] = await sql.query<{ id: string }>(
          `INSERT INTO items (id, list_id, name, name_key, quantity, section, bought_at)
           VALUES (gen_random_uuid(), $1, 'Plátanos', 'platano', '6', 'produce', $2),
                  (gen_random_uuid(), $1, 'Leche', 'leche', '', 'dairy', NULL)
           RETURNING id`,
          [list?.id, '2026-12-01T02:30:00.000Z'],
        )

        expect(await migrate(sql, MIGRATIONS.slice(0, 7))).toBe(1)
        const purchases = await sql.query<{ bought_at: Date | string }>(
          `SELECT list_id, item_id, name, name_key, quantity, section, bought_at,
                  to_char(bought_on, 'YYYY-MM-DD') AS bought_on
           FROM purchases`,
        )
        expect(
          purchases.map((row) => ({ ...row, bought_at: new Date(row.bought_at).toISOString() })),
        ).toEqual([
          {
            list_id: list?.id,
            item_id: bought?.id,
            name: 'Plátanos',
            name_key: 'platano',
            quantity: '6',
            section: 'produce',
            bought_at: '2026-12-01T02:30:00.000Z',
            bought_on: '2026-12-01',
          },
        ])
        expect(await sql.query('SELECT time_zone FROM lists')).toEqual([{ time_zone: null }])
      } finally {
        await sql.close()
      }
    },
    FROM_SCRATCH_MS,
  )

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
