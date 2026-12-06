import { describe, expect, it, vi } from 'vitest'
import { loadConfig, missingDatabaseMessage } from './config'
import { jsonInit, makeTestApp } from './test-helpers'

describe('GET /api/health', () => {
  it('answers ok with the version and no caching', async () => {
    const { app } = await makeTestApp()
    const res = await app.request('/api/health')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as { ok: boolean; version: string }
    expect(body.ok).toBe(true)
    expect(typeof body.version).toBe('string')
  })

  it('answers 503 when the database does not answer', async () => {
    const { app, sql } = await makeTestApp()
    await sql.close()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await app.request('/api/health')
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ ok: false })
    expect(errors).toHaveBeenCalledOnce()
    errors.mockRestore()
  })
})

describe('unknown API routes', () => {
  it('answer a JSON 401 without a session and a JSON 404 with one', async () => {
    const { app, register } = await makeTestApp()
    const anonymous = await app.request('/api/nothing-here')
    expect(anonymous.status).toBe(401)
    expect(await anonymous.json()).toEqual({
      error: 'Necesitas entrar de nuevo.',
      code: 'unauthorized',
    })

    const cookie = await register()
    const res = await app.request('/api/nothing-here', jsonInit('POST', {}, { cookie }))
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'No encontrado.', code: 'not_found' })
  })

  it('refuse bodies over 256 KB', async () => {
    const { app, register } = await makeTestApp()
    const cookie = await register()
    const res = await app.request(
      '/api/nothing-here',
      jsonInit('POST', { text: 'x'.repeat(300 * 1024) }, { cookie }),
    )
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ code: 'too_large' })
  })
})

describe('loadConfig', () => {
  it('opens sign-up unless COMPRAS_SIGNUP is closed, and ignores the dev account in production', () => {
    expect(loadConfig({}, null).signupOpen).toBe(true)
    expect(loadConfig({ COMPRAS_SIGNUP: ' Closed ' }, null).signupOpen).toBe(false)
    const dev = {
      COMPRAS_DEV_EMAIL: 'demo@compras.test',
      COMPRAS_DEV_PASSWORD: 'compras-desarrollo',
    }
    expect(loadConfig(dev, null).devAccount).toEqual({
      email: 'demo@compras.test',
      password: 'compras-desarrollo',
    })
    expect(loadConfig({ ...dev, NODE_ENV: 'production' }, null).devAccount).toBeNull()
  })

  it('reads the port, the mode and the database', () => {
    expect(
      loadConfig({ PORT: '4000', NODE_ENV: 'production', DATABASE_URL: ' postgres://x ' }, null),
    ).toMatchObject({ port: 4000, production: true, databaseUrl: 'postgres://x' })
    expect(loadConfig({ PORT: 'nope', DATABASE_URL: '  ' }, null)).toMatchObject({
      port: 3000,
      production: false,
      databaseUrl: null,
    })
  })

  it('reads the public address (APP_URL), or localhost without one', () => {
    expect(loadConfig({ APP_URL: ' https://compras.example.com/ ' }, null)).toMatchObject({
      appUrl: 'https://compras.example.com',
      appUrlSet: true,
    })
    expect(loadConfig({ APP_URL: 'http://localhost:5173' }, null).appUrl).toBe(
      'http://localhost:5173',
    )
    for (const APP_URL of [undefined, ' ', 'compras.example.com', 'ftp://compras.example.com']) {
      expect(loadConfig({ APP_URL, PORT: '4000' }, null)).toMatchObject({
        appUrl: 'http://localhost:4000',
        appUrlSet: false,
      })
    }
  })

  it('explains a missing DATABASE_URL without printing any connection string', () => {
    for (const production of [true, false]) {
      const message = missingDatabaseMessage(production)
      expect(message).toContain('DATABASE_URL')
      expect(message).not.toMatch(/postgres(ql)?:\/\//)
    }
  })
})
