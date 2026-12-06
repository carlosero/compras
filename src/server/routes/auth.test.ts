import type { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { hashPassword, SESSION_RENEW_AFTER_MS, SESSION_TTL_MS } from '../auth'
import type { Sql } from '../sql'
import {
  jsonInit,
  makeTestApp,
  sessionCookie,
  TEST_BCRYPT_COST,
  TEST_EMAIL,
  TEST_PASSWORD,
} from '../test-helpers'
import type { AppEnv } from './auth'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const credentials = (email: string, password: string, headers: Record<string, string> = {}) =>
  jsonInit('POST', { email, password }, headers)

/** Whether a cookie still opens a session. */
async function signedIn(app: Hono<AppEnv>, cookie: string): Promise<boolean> {
  const res = await app.request('/api/auth/session', { headers: { cookie } })
  return ((await res.json()) as { authenticated: boolean }).authenticated
}

describe('GET /api/auth/session', () => {
  it('says who is logged in and whether new accounts are allowed', async () => {
    const { app, register } = await makeTestApp()
    const anonymous = await app.request('/api/auth/session')
    expect(await anonymous.json()).toEqual({ authenticated: false, user: null, signupOpen: true })

    const cookie = await register()
    const res = await app.request('/api/auth/session', { headers: { cookie } })
    expect(await res.json()).toEqual({
      authenticated: true,
      user: { id: expect.stringMatching(UUID), email: TEST_EMAIL },
      signupOpen: true,
    })
  })

  it('says when sign-up is closed', async () => {
    const { app } = await makeTestApp({ env: { COMPRAS_SIGNUP: 'closed' } })
    const res = await app.request('/api/auth/session')
    expect(await res.json()).toMatchObject({ signupOpen: false })
  })
})

describe('POST /api/auth/register', () => {
  it('creates the account with its list, starts a session and stores only hashes', async () => {
    const { app, sql } = await makeTestApp()
    const res = await app.request(
      '/api/auth/register',
      credentials('  Ana@Example.COM ', TEST_PASSWORD),
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({
      authenticated: true,
      user: { id: expect.stringMatching(UUID), email: 'ana@example.com' },
      signupOpen: true,
    })
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(/^compras_session=[\w-]{43};/)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Lax')
    expect(cookie).toContain(`Max-Age=${SESSION_TTL_MS / 1000}`)
    expect(cookie).not.toContain('Secure')

    const users = await sql.query<{ id: string; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM users',
    )
    expect(users).toHaveLength(1)
    expect(users[0]?.email).toBe('ana@example.com')
    expect(users[0]?.password_hash).toMatch(/^\$2[ab]\$/)
    expect(users[0]?.password_hash).not.toContain(TEST_PASSWORD)

    const lists = await sql.query<{ user_id: string; revision: unknown }>(
      'SELECT user_id, revision FROM lists',
    )
    expect(lists).toHaveLength(1)
    expect(lists[0]?.user_id).toBe(users[0]?.id)
    expect(Number(lists[0]?.revision)).toBe(0)

    // The cookie holds the token; the database, only its SHA-256.
    const token = sessionCookie(res).split('=')[1] ?? ''
    const sessions = await sql.query<{ token_hash: string }>('SELECT token_hash FROM sessions')
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(sessions[0]?.token_hash).not.toBe(token)
  })

  it('gives every new account its own list', async () => {
    const { register, sql } = await makeTestApp()
    await register('ana@example.com')
    await register('luis@example.com')
    const [row] = await sql.query<{ lists: number; owners: number }>(
      'SELECT count(*)::int AS lists, count(DISTINCT user_id)::int AS owners FROM lists',
    )
    expect(row).toEqual({ lists: 2, owners: 2 })
  })

  it('answers 409 for an email that already has an account, whatever its case', async () => {
    const { app, register, sql } = await makeTestApp()
    await register('ana@example.com')
    const res = await app.request(
      '/api/auth/register',
      credentials('ANA@example.com', 'otra-clave-larga'),
    )
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'email_taken' })
    const [row] = await sql.query<{ n: number }>('SELECT count(*)::int AS n FROM lists')
    expect(row?.n).toBe(1)
  })

  it('answers 400 with the reasons for an invalid email or a short password', async () => {
    const { app, sql } = await makeTestApp()
    const res = await app.request('/api/auth/register', credentials('ana@', 'corta'))
    expect(res.status).toBe(400)
    const body = (await res.json()) as { code: string; details: string[] }
    expect(body.code).toBe('bad_request')
    expect(body.details).toEqual([
      'Ese correo no parece válido. Revisa que esté bien escrito.',
      'La contraseña necesita al menos 10 caracteres.',
    ])
    expect(await sql.query('SELECT 1 FROM users')).toEqual([])
  })

  it('answers 400 for a body that is not an object', async () => {
    const { app } = await makeTestApp()
    const res = await app.request('/api/auth/register', jsonInit('POST', 'hola'))
    expect(res.status).toBe(400)
  })

  it('answers 403 when sign-up is closed', async () => {
    const { app } = await makeTestApp({ env: { COMPRAS_SIGNUP: 'closed' } })
    const res = await app.request('/api/auth/register', credentials(TEST_EMAIL, TEST_PASSWORD))
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'signup_closed' })
  })

  it('allows 3 new accounts per IP and hour', async () => {
    const { app, clock } = await makeTestApp()
    const headers = { 'cf-connecting-ip': '203.0.113.9' }
    for (const name of ['uno', 'dos', 'tres']) {
      const res = await app.request(
        '/api/auth/register',
        credentials(`${name}@example.com`, TEST_PASSWORD, headers),
      )
      expect(res.status).toBe(201)
    }
    const fourth = await app.request(
      '/api/auth/register',
      credentials('cuatro@example.com', TEST_PASSWORD, headers),
    )
    expect(fourth.status).toBe(429)
    expect(Number(fourth.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await fourth.json()).toMatchObject({ code: 'too_many_attempts' })

    const otherIp = await app.request(
      '/api/auth/register',
      credentials('cinco@example.com', TEST_PASSWORD, { 'cf-connecting-ip': '198.51.100.2' }),
    )
    expect(otherIp.status).toBe(201)

    clock.now += 61 * 60 * 1000
    const later = await app.request(
      '/api/auth/register',
      credentials('cuatro@example.com', TEST_PASSWORD, headers),
    )
    expect(later.status).toBe(201)
  })
})

describe('POST /api/auth/login', () => {
  it('logs in with the right email and password, ignoring case and spaces in the email', async () => {
    const { app, register, sql } = await makeTestApp()
    await register()
    const res = await app.request('/api/auth/login', credentials(' ANA@example.com', TEST_PASSWORD))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      authenticated: true,
      user: { id: expect.stringMatching(UUID), email: TEST_EMAIL },
    })
    expect(sessionCookie(res)).toMatch(/^compras_session=/)
    const [user] = await sql.query<{ last_login_at: Date | null }>(
      'SELECT last_login_at FROM users',
    )
    expect(user?.last_login_at).toBeInstanceOf(Date)
  })

  it('marks the cookie Secure in production', async () => {
    const { app, register } = await makeTestApp({ production: true })
    await register()
    const res = await app.request('/api/auth/login', credentials(TEST_EMAIL, TEST_PASSWORD))
    expect(res.headers.get('set-cookie')).toContain('Secure')
  })

  it('gives the same 401 for a wrong password and for an unknown email', async () => {
    const { app, register } = await makeTestApp()
    await register()
    const wrongPassword = await app.request(
      '/api/auth/login',
      credentials(TEST_EMAIL, 'no-es-esta-clave'),
    )
    const unknownEmail = await app.request(
      '/api/auth/login',
      credentials('nadie@example.com', TEST_PASSWORD),
    )
    const malformed = await app.request('/api/auth/login', credentials('nadie', TEST_PASSWORD))
    for (const res of [wrongPassword, unknownEmail, malformed]) {
      expect(res.status).toBe(401)
      expect(res.headers.get('set-cookie')).toBeNull()
      expect(await res.json()).toEqual({
        error: 'El correo o la contraseña no son correctos.',
        code: 'wrong_credentials',
      })
    }
  })

  it('ignores what bcrypt would cut: a password longer than 72 bytes never matches', async () => {
    const { app, register } = await makeTestApp()
    const password72 = 'x'.repeat(72)
    await register(TEST_EMAIL, password72)
    const longer = await app.request('/api/auth/login', credentials(TEST_EMAIL, `${password72}y`))
    expect(longer.status).toBe(401)
  })

  it('answers 400 when the email or the password is missing', async () => {
    const { app } = await makeTestApp()
    expect((await app.request('/api/auth/login', jsonInit('POST', {}))).status).toBe(400)
    expect((await app.request('/api/auth/login', credentials(TEST_EMAIL, ''))).status).toBe(400)
  })

  it('blocks an IP after 5 failures, even with the right password, but not other IPs', async () => {
    const { app, register } = await makeTestApp()
    await register()
    const headers = { 'cf-connecting-ip': '203.0.113.7' }
    for (let i = 0; i < 5; i++) {
      const res = await app.request('/api/auth/login', credentials(TEST_EMAIL, 'mal', headers))
      expect(res.status).toBe(401)
    }
    const blocked = await app.request(
      '/api/auth/login',
      credentials(TEST_EMAIL, TEST_PASSWORD, headers),
    )
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await blocked.json()).toMatchObject({ code: 'too_many_attempts' })

    const otherIp = await app.request(
      '/api/auth/login',
      credentials(TEST_EMAIL, TEST_PASSWORD, { 'cf-connecting-ip': '198.51.100.1' }),
    )
    expect(otherIp.status).toBe(200)
  })

  it('blocks an account after 10 failures from different IPs, for 15 minutes', async () => {
    const { app, register, clock } = await makeTestApp()
    await register()
    for (let i = 0; i < 10; i++) {
      const headers = { 'cf-connecting-ip': `198.51.100.${10 + i}` }
      const res = await app.request('/api/auth/login', credentials(TEST_EMAIL, 'mal', headers))
      expect(res.status).toBe(401)
    }
    const blocked = await app.request(
      '/api/auth/login',
      credentials(TEST_EMAIL, TEST_PASSWORD, { 'cf-connecting-ip': '192.0.2.1' }),
    )
    expect(blocked.status).toBe(429)

    clock.now += 16 * 60 * 1000
    const later = await app.request(
      '/api/auth/login',
      credentials(TEST_EMAIL, TEST_PASSWORD, { 'cf-connecting-ip': '192.0.2.1' }),
    )
    expect(later.status).toBe(200)
  })
})

describe('sessions', () => {
  it('protect the API: 401 without a session, through with one', async () => {
    const { app, register } = await makeTestApp()
    expect((await app.request('/api/list')).status).toBe(401)
    const cookie = await register()
    const res = await app.request('/api/does-not-exist', { headers: { cookie } })
    expect(res.status).toBe(404)
  })

  it('reject a tampered or made-up cookie', async () => {
    const { app, register } = await makeTestApp()
    const cookie = await register()
    const tampered = `${cookie.slice(0, -3)}abc`
    for (const value of [tampered, 'compras_session=hola', `compras_session=${'A'.repeat(43)}`]) {
      expect(await signedIn(app, value)).toBe(false)
      expect((await app.request('/api/list', { headers: { cookie: value } })).status).toBe(401)
    }
  })

  it('expire 30 days after the last use, and each day of use renews them', async () => {
    const { app, clock, register } = await makeTestApp()
    const cookie = await register()

    // Within the first day: no renewal, no new cookie.
    clock.now += SESSION_RENEW_AFTER_MS - 1000
    const early = await app.request('/api/auth/session', { headers: { cookie } })
    expect(await early.json()).toMatchObject({ authenticated: true })
    expect(early.headers.get('set-cookie')).toBeNull()

    // After a day: 30 more days, and the cookie is sent again.
    clock.now += 2000
    const renewed = await app.request('/api/auth/session', { headers: { cookie } })
    expect(await renewed.json()).toMatchObject({ authenticated: true })
    expect(renewed.headers.get('set-cookie')).toContain(`Max-Age=${SESSION_TTL_MS / 1000}`)

    clock.now += SESSION_TTL_MS - 1000
    expect(await signedIn(app, cookie)).toBe(true)

    clock.now += SESSION_TTL_MS + 1
    expect(await signedIn(app, cookie)).toBe(false)
  })

  it('that expired are removed by the cleanup', async () => {
    const { app, clock, register, sql } = await makeTestApp()
    await register()
    clock.now += SESSION_TTL_MS + 1
    const { Accounts } = await import('../domain/accounts')
    expect(await new Accounts(sql, () => clock.now).deleteExpiredSessions()).toBe(1)
    expect(await sql.query('SELECT 1 FROM sessions')).toEqual([])
    expect((await app.request('/api/auth/session')).status).toBe(200)
  })

  it('end with «Salir»: the cookie is cleared and the session no longer works', async () => {
    const { app, register, sql } = await makeTestApp()
    const cookie = await register()
    const res = await app.request('/api/auth/logout', jsonInit('POST', undefined, { cookie }))
    expect(res.status).toBe(204)
    expect(res.headers.get('set-cookie')).toMatch(/^compras_session=;.*Max-Age=0/)
    expect(await sql.query('SELECT 1 FROM sessions')).toEqual([])
    expect(await signedIn(app, cookie)).toBe(false)
  })

  it('«Salir» without a session still answers 204', async () => {
    const { app } = await makeTestApp()
    const res = await app.request('/api/auth/logout', jsonInit('POST', undefined))
    expect(res.status).toBe(204)
  })

  it('each login is its own session: leaving on one device keeps the other', async () => {
    const { app, register, login } = await makeTestApp()
    const laptop = await register()
    const phone = await login()
    await app.request('/api/auth/logout', jsonInit('POST', undefined, { cookie: laptop }))
    expect(await signedIn(app, phone)).toBe(true)
    expect(await signedIn(app, laptop)).toBe(false)
  })
})

describe('accounts created outside the app', () => {
  it('log in with a hash made elsewhere and get a list the first time', async () => {
    const { app, sql } = await makeTestApp()
    await sql.query(`INSERT INTO users (email, password_hash) VALUES ('luis@example.com', $1)`, [
      await hashPassword('la-de-luis-123', TEST_BCRYPT_COST),
    ])
    const res = await app.request(
      '/api/auth/login',
      credentials('luis@example.com', 'la-de-luis-123'),
    )
    expect(res.status).toBe(200)
    expect(await signedIn(app, sessionCookie(res))).toBe(true)
    const [row] = await sql.query<{ n: number }>('SELECT count(*)::int AS n FROM lists')
    expect(row?.n).toBe(1)
  })

  it('cannot keep a password in plain text', async () => {
    const { sql } = await makeTestApp()
    await expect(
      sql.query(
        `INSERT INTO users (email, password_hash) VALUES ('luis@example.com', 'contraseña')`,
      ),
    ).rejects.toThrow()
  })
})

describe('the owner, from psql', () => {
  const count = async (sql: Sql, table: 'sessions' | 'lists' | 'users') =>
    (await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0]?.n

  it('resets a password with crypt(): the new one works and open sessions end', async () => {
    const { app, sql, register, login } = await makeTestApp()
    const laptop = await register()
    const phone = await login()
    const other = await register('luis@example.com')

    // The recipe of the README, at the tests' bcrypt cost.
    await sql.query(
      `UPDATE users SET password_hash = crypt($1, gen_salt('bf', ${TEST_BCRYPT_COST})) WHERE email = $2`,
      ['la-nueva-contrasena', TEST_EMAIL],
    )

    expect(await signedIn(app, laptop)).toBe(false)
    expect(await signedIn(app, phone)).toBe(false)
    expect(await signedIn(app, other)).toBe(true)
    const old = await app.request('/api/auth/login', credentials(TEST_EMAIL, TEST_PASSWORD))
    expect(old.status).toBe(401)
    const fresh = await app.request(
      '/api/auth/login',
      credentials(TEST_EMAIL, 'la-nueva-contrasena'),
    )
    expect(fresh.status).toBe(200)
  })

  it('keeps sessions when the account changes but its password does not', async () => {
    const { app, sql, register } = await makeTestApp()
    const cookie = await register()
    await sql.query('UPDATE users SET last_login_at = now(), password_hash = password_hash')
    expect(await signedIn(app, cookie)).toBe(true)
  })

  it('deletes an account with its sessions and its list, and nothing else', async () => {
    const { app, sql, register } = await makeTestApp()
    const ana = await register()
    const luis = await register('luis@example.com')

    await sql.query('DELETE FROM users WHERE email = $1', [TEST_EMAIL])

    expect(await signedIn(app, ana)).toBe(false)
    expect(await signedIn(app, luis)).toBe(true)
    expect(await count(sql, 'users')).toBe(1)
    expect(await count(sql, 'sessions')).toBe(1)
    expect(await count(sql, 'lists')).toBe(1)
  })
})

describe('CSRF guard', () => {
  it('rejects writes that are not JSON', async () => {
    const { app } = await makeTestApp()
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `email=${TEST_EMAIL}&password=${TEST_PASSWORD}`,
    })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'csrf' })
  })

  it('rejects a foreign Origin and accepts our own', async () => {
    const { app, register } = await makeTestApp()
    await register()
    const foreign = await app.request(
      'http://compras.example/api/auth/login',
      credentials(TEST_EMAIL, TEST_PASSWORD, {
        origin: 'https://evil.example',
        host: 'compras.example',
      }),
    )
    expect(foreign.status).toBe(403)

    const ours = await app.request(
      'http://compras.example/api/auth/login',
      credentials(TEST_EMAIL, TEST_PASSWORD, {
        origin: 'http://compras.example',
        host: 'compras.example',
      }),
    )
    expect(ours.status).toBe(200)
  })

  it('rejects a malformed Origin', async () => {
    const { app } = await makeTestApp()
    const res = await app.request(
      '/api/auth/login',
      credentials(TEST_EMAIL, TEST_PASSWORD, { origin: 'null' }),
    )
    expect(res.status).toBe(403)
  })

  it('lets reads through without JSON', async () => {
    const { app } = await makeTestApp()
    const res = await app.request('/api/auth/session', { headers: { origin: 'https://x.example' } })
    expect(res.status).toBe(200)
  })
})
