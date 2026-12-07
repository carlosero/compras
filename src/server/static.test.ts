import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { isServerPath } from './static'
import { makeTestApp } from './test-helpers'

const clientDir = mkdtempSync(join(tmpdir(), 'compras-client-'))
mkdirSync(join(clientDir, 'assets'))
writeFileSync(join(clientDir, 'index.html'), '<!doctype html><title>Compras</title>')
writeFileSync(join(clientDir, 'assets', 'app-1234.js'), 'console.log(1)')
writeFileSync(join(clientDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
writeFileSync(join(clientDir, 'manifest.webmanifest'), '{"name":"Compras"}')
writeFileSync(join(clientDir, 'sw.js'), 'self.addEventListener("fetch", () => {})')
afterAll(() => rmSync(clientDir, { recursive: true, force: true }))

const { app } = await makeTestApp({ production: true, clientDir })

describe('the built client', () => {
  it.each(['/', '/index.html', '/entrar', '/registro', '/ajustes', '/conectar?client_id=x'])(
    'serves index.html at %s without a long cache',
    async (path) => {
      const res = await app.request(path)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      // no-transform: nothing on the way (Cloudflare's analytics beacon) is added to the page.
      expect(res.headers.get('cache-control')).toBe('no-cache, no-transform')
      expect(await res.text()).toContain('<title>Compras</title>')
    },
  )

  it('serves hashed assets with a long cache, which Cloudflare may still compress', async () => {
    const res = await app.request('/assets/app-1234.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
  })

  it('serves other files, revalidated every time', async () => {
    const res = await app.request('/favicon.svg')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-cache')
  })

  it('serves what makes it installable: the manifest and the service worker', async () => {
    const manifest = await app.request('/manifest.webmanifest')
    expect(manifest.status).toBe(200)
    expect(manifest.headers.get('content-type')).toContain('application/manifest+json')
    // A new version is noticed because the service worker is never kept stale.
    const worker = await app.request('/sw.js')
    expect(worker.status).toBe(200)
    expect(worker.headers.get('content-type')).toContain('javascript')
    expect(worker.headers.get('cache-control')).toBe('no-cache')
  })

  it('answers 404 for missing files instead of the page', async () => {
    const res = await app.request('/missing.png')
    expect(res.status).toBe(404)
  })

  it.each(['/mcp', '/oauth/token', '/.well-known/something'])(
    'leaves %s to the server',
    async (path) => {
      const res = await app.request(path)
      expect(res.status).toBeGreaterThanOrEqual(400)
      expect(res.headers.get('content-type') ?? '').not.toContain('text/html')
      expect(await res.text()).not.toContain('<title>Compras</title>')
    },
  )

  it('keeps API errors in JSON', async () => {
    const res = await app.request('/api/nothing-here')
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ code: 'unauthorized' })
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
