import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from './app'
import { loadConfig } from './config'
import { isServerPath } from './static'

const clientDir = mkdtempSync(join(tmpdir(), 'compras-client-'))
mkdirSync(join(clientDir, 'assets'))
writeFileSync(join(clientDir, 'index.html'), '<!doctype html><title>Compras</title>')
writeFileSync(join(clientDir, 'assets', 'app-1234.js'), 'console.log(1)')
writeFileSync(join(clientDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
afterAll(() => rmSync(clientDir, { recursive: true, force: true }))

const app = createApp({ config: loadConfig({ NODE_ENV: 'production' }, clientDir) })

describe('the built client', () => {
  it.each(['/', '/index.html', '/entrar', '/registro', '/ajustes', '/conectar?client_id=x'])(
    'serves index.html at %s without a long cache',
    async (path) => {
      const res = await app.request(path)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      expect(res.headers.get('cache-control')).toBe('no-cache')
      expect(await res.text()).toContain('<title>Compras</title>')
    },
  )

  it('serves hashed assets with a long cache', async () => {
    const res = await app.request('/assets/app-1234.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('immutable')
  })

  it('serves other files, revalidated every time', async () => {
    const res = await app.request('/favicon.svg')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-cache')
  })

  it('answers 404 for missing files instead of the page', async () => {
    const res = await app.request('/missing.png')
    expect(res.status).toBe(404)
  })

  it.each(['/mcp', '/oauth/token', '/.well-known/something'])(
    'leaves %s to the server',
    async (path) => {
      const res = await app.request(path)
      expect(res.status).toBe(404)
      expect(await res.text()).not.toContain('<title>Compras</title>')
    },
  )

  it('keeps API errors in JSON', async () => {
    const res = await app.request('/api/nothing-here')
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'not_found' })
  })
})

describe('isServerPath', () => {
  it('matches the server prefixes and nothing that only starts like them', () => {
    expect(isServerPath('/api')).toBe(true)
    expect(isServerPath('/api/list')).toBe(true)
    expect(isServerPath('/mcp')).toBe(true)
    expect(isServerPath('/oauth/authorize')).toBe(true)
    expect(isServerPath('/.well-known/oauth-protected-resource')).toBe(true)
    expect(isServerPath('/apis')).toBe(false)
    expect(isServerPath('/conectar')).toBe(false)
  })
})
