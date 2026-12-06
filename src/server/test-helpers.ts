import { PGlite, type PGliteInterface } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import type { Hono } from 'hono'
import { beforeAll, onTestFinished } from 'vitest'
import { createApp } from './app'
import { loadConfig } from './config'
import { type AuthLimiters, defaultAuthLimiters } from './limits'
import { migrate } from './migrations'
import type { AppEnv } from './routes/auth'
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

// Otherwise the first test of each file pays for preparing the template
// (PGlite in WebAssembly and every migration): on a busy CI machine that takes
// longer than a test's own time. Every file that uses these helpers prepares
// it before its tests, with time to spare.
beforeAll(async () => {
  await migratedTemplate()
}, 60_000)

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

export const TEST_EMAIL = 'ana@example.com'
export const TEST_PASSWORD = 'una-contrasena-de-prueba'
/** The lowest bcrypt cost: the tests hash many passwords. */
export const TEST_BCRYPT_COST = 4

export interface TestAppOptions {
  production?: boolean
  /** Extra environment for loadConfig, e.g. { COMPRAS_SIGNUP: 'closed' }. */
  env?: NodeJS.ProcessEnv
  clientDir?: string | null
  start?: number
}

export interface TestApp {
  app: Hono<AppEnv>
  sql: Sql
  limiters: AuthLimiters
  clock: { now: number }
  /** Creates an account and returns its session cookie. */
  register: (email?: string, password?: string) => Promise<string>
  /** Logs in with an existing account and returns its session cookie. */
  login: (email?: string, password?: string) => Promise<string>
}

/** The app wired for tests: fresh database, controllable clock, fresh limiters, cheap bcrypt. */
export async function makeTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const clock = { now: options.start ?? Date.UTC(2026, 11, 5, 12) }
  const config = loadConfig(
    { NODE_ENV: options.production ? 'production' : 'test', ...options.env },
    options.clientDir ?? null,
  )
  const sql = await makeTestDatabase()
  const limiters = defaultAuthLimiters()
  const app = createApp({
    config,
    sql,
    limiters,
    now: () => clock.now,
    bcryptCost: TEST_BCRYPT_COST,
  })

  async function register(email = TEST_EMAIL, password = TEST_PASSWORD): Promise<string> {
    const res = await app.request('/api/auth/register', jsonInit('POST', { email, password }))
    if (res.status !== 201) throw new Error(`register failed with ${res.status}`)
    return sessionCookie(res)
  }

  async function login(email = TEST_EMAIL, password = TEST_PASSWORD): Promise<string> {
    const res = await app.request('/api/auth/login', jsonInit('POST', { email, password }))
    if (res.status !== 200) throw new Error(`login failed with ${res.status}`)
    return sessionCookie(res)
  }

  return { app, sql, limiters, clock, register, login }
}

/** "compras_session=…" from a response's Set-Cookie, ready for a Cookie header. */
export function sessionCookie(res: Response): string {
  const header = res.headers.get('set-cookie') ?? ''
  const pair = header.split(';')[0] ?? ''
  if (!pair.startsWith('compras_session=')) throw new Error('no session cookie in response')
  return pair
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
