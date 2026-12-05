import { describe, expect, it } from 'vitest'
import { createApp } from './app'
import { loadConfig } from './config'

const app = createApp({ config: loadConfig({ NODE_ENV: 'test' }, null) })

describe('GET /api/health', () => {
  it('answers ok with the version and no caching', async () => {
    const res = await app.request('/api/health')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as { ok: boolean; version: string }
    expect(body.ok).toBe(true)
    expect(typeof body.version).toBe('string')
  })
})

describe('unknown API routes', () => {
  it('answer a JSON 404', async () => {
    const res = await app.request('/api/nothing-here', { method: 'POST' })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'No encontrado.', code: 'not_found' })
  })
})

describe('loadConfig', () => {
  it('reads the port and the mode', () => {
    expect(loadConfig({ PORT: '4000', NODE_ENV: 'production' }, null)).toMatchObject({
      port: 4000,
      production: true,
    })
    expect(loadConfig({ PORT: 'nope' }, null)).toMatchObject({ port: 3000, production: false })
  })
})
