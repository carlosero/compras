import { describe, expect, it } from 'vitest'
import { visitorScheme } from './https'
import { CONTENT_SECURITY_POLICY } from './security'
import { makeTestApp } from './test-helpers'

const { app } = await makeTestApp({ production: true })

describe('visitorScheme', () => {
  it('reads the scheme from CF-Visitor', () => {
    expect(visitorScheme('{"scheme":"http"}')).toBe('http')
    expect(visitorScheme('{"scheme":"https"}')).toBe('https')
  })

  it('ignores missing or malformed headers', () => {
    expect(visitorScheme(undefined)).toBeNull()
    expect(visitorScheme('not json')).toBeNull()
    expect(visitorScheme('{"scheme":"ftp"}')).toBeNull()
  })
})

describe('https redirect', () => {
  it('redirects plain-HTTP visitors with 301, keeping path and query', async () => {
    const res = await app.request('http://compras.example/entrar?next=%2Fajustes', {
      headers: { 'cf-visitor': '{"scheme":"http"}', host: 'compras.example' },
    })
    expect(res.status).toBe(301)
    expect(res.headers.get('location')).toBe('https://compras.example/entrar?next=%2Fajustes')
  })

  it('serves https visitors with HSTS', async () => {
    const res = await app.request('/api/health', {
      headers: { 'cf-visitor': '{"scheme":"https"}' },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000')
  })

  it('does not send HSTS without Cloudflare (direct health checks)', async () => {
    const res = await app.request('/api/health')
    expect(res.status).toBe(200)
    expect(res.headers.get('strict-transport-security')).toBeNull()
  })
})

describe('security headers', () => {
  it.each(['/api/health', '/api/nothing-here', '/robots.txt'])('are sent on %s', async (path) => {
    const res = await app.request(path)
    expect(res.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  })

  it('include the policy of the architecture', () => {
    expect(CONTENT_SECURITY_POLICY).toBe(
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    )
  })
})

describe('no indexing', () => {
  it('serves a robots.txt that disallows everything', async () => {
    const res = await app.request('/robots.txt')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('User-agent: *\nDisallow: /\n')
  })
})
