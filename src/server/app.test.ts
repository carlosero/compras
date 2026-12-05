import { describe, expect, it, vi } from 'vitest'
import { loadConfig, missingDatabaseMessage } from './config'
import { makeTestApp } from './test-helpers'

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
  it('answer a JSON 404', async () => {
    const { app } = await makeTestApp()
    const res = await app.request('/api/nothing-here', { method: 'POST' })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'No encontrado.', code: 'not_found' })
  })
})

describe('loadConfig', () => {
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

  it('explains a missing DATABASE_URL without printing any connection string', () => {
    for (const production of [true, false]) {
      const message = missingDatabaseMessage(production)
      expect(message).toContain('DATABASE_URL')
      expect(message).not.toMatch(/postgres(ql)?:\/\//)
    }
  })
})
