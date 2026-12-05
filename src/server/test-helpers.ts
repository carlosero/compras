import { PGlite, type PGliteInterface } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import type { Hono } from 'hono'
import { onTestFinished } from 'vitest'
import { createApp } from './app'
import { loadConfig } from './config'
import { migrate } from './migrations'
import type { Sql } from './sql'

type PGliteTarget = Pick<PGliteInterface, 'query' | 'exec'>

/** The Sql interface over PGlite (Postgres in WebAssembly), for the tests. */
export function pgliteSql(db: PGliteInterface): Sql {
  let closed = false
  const wrap = (target: PGliteTarget, inTransaction: boolean): Sql => ({
    async query<R>(text: string, params: readonly unknown[] = []) {
      return (await target.query<R>(text, [...params])).rows
    },
    async exec(text) {
      await target.exec(text)
    },
    transaction(fn) {
      if (inTransaction) throw new Error('Nested transactions are not supported')
      return db.transaction((tx) => fn(wrap(tx, true)))
    },
    async close() {
      if (inTransaction || closed) return
      closed = true
      await db.close()
    },
  })
  return wrap(db, false)
}

/** An empty PGlite database with the extensions the migrations need. */
export function emptyDatabase(): Promise<PGliteInterface> {
  return PGlite.create({ extensions: { pgcrypto } })
}

let template: Promise<PGliteInterface> | null = null

/** One migrated database per test file; every test gets its own copy. */
function migratedTemplate(): Promise<PGliteInterface> {
  template ??= (async () => {
    const db = await emptyDatabase()
    await migrate(pgliteSql(db))
    return db
  })()
  return template
}

/**
 * A fresh, migrated database. Made inside a test, it is closed when the test
 * ends; made at the top of a file, it lives as long as the file's worker.
 */
export async function makeTestDatabase(): Promise<Sql> {
  const sql = pgliteSql(await (await migratedTemplate()).clone())
  try {
    onTestFinished(() => sql.close())
  } catch {
    // Not inside a test.
  }
  return sql
}

export interface TestAppOptions {
  production?: boolean
  /** Extra environment for loadConfig. */
  env?: NodeJS.ProcessEnv
  clientDir?: string | null
}

export interface TestApp {
  app: Hono
  sql: Sql
}

/** The app wired for tests, over a fresh database. */
export async function makeTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const config = loadConfig(
    { NODE_ENV: options.production ? 'production' : 'test', ...options.env },
    options.clientDir ?? null,
  )
  const sql = await makeTestDatabase()
  return { app: createApp({ config, sql }), sql }
}

export function jsonInit(
  method: string,
  body: unknown,
  headers: Record<string, string> = {},
): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }
}
