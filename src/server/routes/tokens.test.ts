import { describe, expect, it } from 'vitest'
import type { ApiErrorBody } from '../../shared/api'
import {
  type CreatedTokenResponse,
  MAX_TOKENS_PER_ACCOUNT,
  type TokensResponse,
} from '../../shared/tokens'
import { hashToken } from '../auth'
import { jsonInit, makeTestApp, TEST_BCRYPT_COST } from '../test-helpers'

const TOKEN = /^cpat_[A-Za-z0-9_-]{43}$/

/** The app with two accounts, Ana and Beto, and their /api/tokens. */
async function setup() {
  const test = await makeTestApp()
  const as = (cookie: string) => {
    const call = async <T>(method: string, path: string, body?: unknown) => {
      const res = await test.app.request(`/api${path}`, jsonInit(method, body, { cookie }))
      const text = await res.text()
      return { status: res.status, body: (text ? JSON.parse(text) : null) as T }
    }
    return {
      call,
      list: async () => (await call<TokensResponse>('GET', '/tokens')).body.tokens,
      create: (name: unknown) =>
        call<CreatedTokenResponse & ApiErrorBody>('POST', '/tokens', { name }),
      revoke: (id: string) => call<ApiErrorBody | null>('DELETE', `/tokens/${id}`),
    }
  }
  const ana = as(await test.register('ana@example.com'))
  const beto = as(await test.register('beto@example.com'))
  return { ...test, ana, beto }
}

describe('/api/tokens', () => {
  it('creates a token that is shown once and kept only as its hash', async () => {
    const { ana, sql } = await setup()
    expect(await ana.list()).toEqual([])

    const created = await ana.create('  Claude Code   (portátil) ')
    expect(created.status).toBe(201)
    expect(created.body).toEqual({
      id: expect.any(String),
      name: 'Claude Code (portátil)',
      token: expect.stringMatching(TOKEN),
      createdAt: '2026-12-05T12:00:00.000Z',
      lastUsedAt: null,
    })

    const stored = await sql.query<{ token_hash: string }>('SELECT token_hash FROM personal_tokens')
    expect(stored).toEqual([{ token_hash: hashToken(created.body.token) }])

    const listed = await ana.list()
    expect(listed).toEqual([
      {
        id: created.body.id,
        name: 'Claude Code (portátil)',
        createdAt: '2026-12-05T12:00:00.000Z',
        lastUsedAt: null,
      },
    ])
    expect(JSON.stringify(listed)).not.toContain(created.body.token)
  })

  it('lists the newest first, and only the account’s own', async () => {
    const { ana, beto, clock } = await setup()
    await ana.create('Portátil')
    clock.now += 60_000
    await ana.create('Servidor')
    await beto.create('De Beto')
    expect((await ana.list()).map((token) => token.name)).toEqual(['Servidor', 'Portátil'])
    expect((await beto.list()).map((token) => token.name)).toEqual(['De Beto'])
  })

  it('needs a name, of up to 60 characters', async () => {
    const { ana } = await setup()
    for (const name of ['', '   ', 'x'.repeat(61), 42, null, 'con\u0000nulo']) {
      const res = await ana.create(name)
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('bad_request')
    }
    expect((await ana.create('')).body.error).toBe('Ponle un nombre: dónde lo vas a usar.')
    expect((await ana.create('x'.repeat(60))).status).toBe(201)
  })

  it(`keeps at most ${MAX_TOKENS_PER_ACCOUNT} per account`, async () => {
    const { ana, beto } = await setup()
    for (let i = 0; i < MAX_TOKENS_PER_ACCOUNT; i++) {
      expect((await ana.create(`Token ${i}`)).status).toBe(201)
    }
    const refused = await ana.create('Uno más')
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ code: 'too_many_tokens' })
    expect(refused.body.error).toContain('Revoca')
    expect((await beto.create('El de Beto')).status).toBe(201)
  })

  it('revokes a token of the account, and only of the account', async () => {
    const { ana, beto } = await setup()
    const own = (await ana.create('Portátil')).body
    const other = (await beto.create('De Beto')).body

    expect((await ana.revoke(other.id)).status).toBe(404)
    expect(await beto.list()).toHaveLength(1)

    expect((await ana.revoke(own.id)).status).toBe(204)
    expect(await ana.list()).toEqual([])
    expect((await ana.revoke(own.id)).status).toBe(404)
    expect((await ana.revoke('no-es-un-id')).status).toBe(404)
  })

  it('needs a session', async () => {
    const { app } = await setup()
    expect((await app.request('/api/tokens')).status).toBe(401)
    const res = await app.request('/api/tokens', jsonInit('POST', { name: 'X' }))
    expect(res.status).toBe(401)
  })

  it('goes away when the password changes (the owner resets it from psql)', async () => {
    const { ana, beto, sql } = await setup()
    await ana.create('Portátil')
    await beto.create('De Beto')
    await sql.query(
      `UPDATE users SET password_hash = crypt('otra-clave-larga', gen_salt('bf', ${TEST_BCRYPT_COST})) WHERE email = $1`,
      ['ana@example.com'],
    )
    const left = await sql.query<{ name: string }>('SELECT name FROM personal_tokens')
    expect(left).toEqual([{ name: 'De Beto' }])
  })
})
