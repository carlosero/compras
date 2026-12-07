import { createHash, randomBytes } from 'node:crypto'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { ApiErrorBody } from '../../shared/api'
import type { ListSnapshot } from '../../shared/item'
import type {
  AuthorizeDecisionResponse,
  ConnectionsResponse,
  OAuthClientResponse,
} from '../../shared/oauth'
import { OAuthStore } from '../domain/oauth'
import type { Sql } from '../sql'
import { jsonInit, makeTestApp, type TestApp } from '../test-helpers'

const APP_URL = 'https://compras.example.com'
const MCP_URL = `${APP_URL}/mcp`
const REDIRECT = 'https://claude.example.com/api/mcp/auth_callback'
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

interface TokenBody {
  access_token: string
  token_type: string
  expires_in: number
  refresh_token: string
  scope: string
}

interface OAuthError {
  error: string
  error_description?: string
}

interface Registered {
  client_id: string
  client_secret?: string
  token_endpoint_auth_method: string
  redirect_uris: string[]
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

async function setup() {
  const test = await makeTestApp({ env: { APP_URL } })
  const cookie = await test.register('ana@example.com')
  return { ...test, cookie }
}

async function register(test: TestApp, body: Record<string, unknown> = {}, ip = '203.0.113.9') {
  return test.app.request(`${APP_URL}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify({
      client_name: 'Claude',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
      ...body,
    }),
  })
}

async function publicClient(test: TestApp, body: Record<string, unknown> = {}) {
  const res = await register(test, body)
  expect(res.status).toBe(201)
  return (await res.json()) as Registered
}

function authorizeQuery(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'estado-123',
    scope: 'mcp',
    resource: MCP_URL,
    ...extra,
  })
}

function decide(test: TestApp, cookie: string, query: string, approve = true) {
  return test.app.request(
    `${APP_URL}/api/oauth/authorize`,
    jsonInit('POST', { approve, query }, { cookie }),
  )
}

/** «Permitir» on /conectar: the code that comes back in redirectTo. */
async function approve(test: TestApp, cookie: string, clientId: string, challenge: string) {
  const res = await decide(test, cookie, authorizeQuery(clientId, challenge).toString())
  expect(res.status).toBe(200)
  const { redirectTo } = (await res.json()) as AuthorizeDecisionResponse
  const url = new URL(redirectTo)
  expect(`${url.origin}${url.pathname}`).toBe(REDIRECT)
  expect(url.searchParams.get('state')).toBe('estado-123')
  expect(url.searchParams.get('iss')).toBe(APP_URL)
  const code = url.searchParams.get('code')
  if (!code) throw new Error('no code in redirectTo')
  return code
}

function token(test: TestApp, form: Record<string, string>, headers: Record<string, string> = {}) {
  return test.app.request(`${APP_URL}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(form).toString(),
  })
}

/** Register, «Permitir» and exchange the code: a connected client and its tokens. */
async function connectClient(test: TestApp, cookie: string, body: Record<string, unknown> = {}) {
  const client = await publicClient(test, body)
  const { verifier, challenge } = pkce()
  const code = await approve(test, cookie, client.client_id, challenge)
  const res = await token(test, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    client_id: client.client_id,
  })
  expect(res.status).toBe(200)
  return { client, tokens: (await res.json()) as TokenBody }
}

function refresh(test: TestApp, clientId: string, refreshToken: string) {
  return token(test, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
  })
}

/** A raw initialize on /mcp. */
function mcp(test: TestApp, headers: Record<string, string>) {
  return test.app.request(MCP_URL, {
    method: 'POST',
    headers: {
      host: 'compras.example.com',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'pruebas', version: '1' },
      },
    }),
  })
}

const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` })

async function connections(test: TestApp, cookie: string) {
  const res = await test.app.request(`${APP_URL}/api/connections`, { headers: { cookie } })
  expect(res.status).toBe(200)
  return ((await res.json()) as ConnectionsResponse).connections
}

describe('discovery metadata', () => {
  it('describes the MCP as a protected resource (RFC 9728), also with its path', async () => {
    const { app } = await setup()
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const res = await app.request(`${APP_URL}${path}`, { headers: { origin: 'https://x.test' } })
      expect(res.status).toBe(200)
      expect(res.headers.get('access-control-allow-origin')).toBe('*')
      expect(await res.json()).toEqual({
        resource: MCP_URL,
        authorization_servers: [APP_URL],
        scopes_supported: ['mcp'],
        bearer_methods_supported: ['header'],
        resource_name: 'Compras',
      })
    }
  })

  it('describes the authorization server (RFC 8414), also with a path', async () => {
    const { app } = await setup()
    for (const path of [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-authorization-server/mcp',
    ]) {
      const res = await app.request(`${APP_URL}${path}`, { headers: { origin: 'https://x.test' } })
      expect(res.status).toBe(200)
      expect(res.headers.get('access-control-allow-origin')).toBe('*')
      expect(await res.json()).toEqual({
        issuer: APP_URL,
        authorization_endpoint: `${APP_URL}/oauth/authorize`,
        token_endpoint: `${APP_URL}/oauth/token`,
        registration_endpoint: `${APP_URL}/oauth/register`,
        scopes_supported: ['mcp'],
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: [
          'none',
          'client_secret_post',
          'client_secret_basic',
        ],
        authorization_response_iss_parameter_supported: true,
      })
    }
  })

  it('answers the CORS preflight, without cookies or a session', async () => {
    const { app } = await setup()
    const res = await app.request(`${APP_URL}/.well-known/oauth-authorization-server`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://claude.example.com',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'mcp-protocol-version',
      },
    })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-allow-methods')).toContain('GET')
    expect(res.headers.get('access-control-allow-headers')).toContain('mcp-protocol-version')
    expect(res.headers.get('access-control-allow-credentials')).toBeNull()
  })

  it('is what the 401 of /mcp points to', async () => {
    const res = await mcp(await setup(), {})
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${APP_URL}/.well-known/oauth-protected-resource"`,
    )
  })
})

describe('POST /oauth/register', () => {
  it('registers a public client', async () => {
    const test = await setup()
    const res = await register(test)
    expect(res.status).toBe(201)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    const body = (await res.json()) as Registered & Record<string, unknown>
    expect(body).toMatchObject({
      client_name: 'Claude',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    })
    expect(body.client_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(body.client_secret).toBeUndefined()
  })

  it('registers a confidential client and shows its secret only now', async () => {
    const test = await setup()
    const res = await register(test, { token_endpoint_auth_method: 'client_secret_post' })
    expect(res.status).toBe(201)
    const body = (await res.json()) as Registered
    expect(body.client_secret).toMatch(/^cocs_[A-Za-z0-9_-]{43}$/)
    const [row] = await test.sql.query<{ secret_hash: string }>(
      'SELECT secret_hash FROM oauth_clients WHERE client_id = $1',
      [body.client_id],
    )
    expect(row?.secret_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(row?.secret_hash).not.toContain(body.client_secret)
  })

  it('refuses a redirect_uri that is not https (or http on the machine itself)', async () => {
    const test = await setup()
    for (const uri of [
      'http://claude.example.com/callback',
      'https://claude.example.com/callback#x',
      'claude://callback',
    ]) {
      const res = await register(test, { redirect_uris: [uri] })
      expect(res.status).toBe(400)
      expect(((await res.json()) as OAuthError).error).toBe('invalid_redirect_uri')
    }
    expect((await register(test, { redirect_uris: ['http://localhost:8080/cb'] })).status).toBe(201)
  })

  it('refuses metadata it does not support, and a body that is not JSON', async () => {
    const test = await setup()
    const res = await register(test, { grant_types: ['client_credentials'] })
    expect(res.status).toBe(400)
    expect(((await res.json()) as OAuthError).error).toBe('invalid_client_metadata')
    const notJson = await test.app.request(`${APP_URL}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'no es json',
    })
    expect(notJson.status).toBe(400)
    expect(((await notJson.json()) as OAuthError).error).toBe('invalid_client_metadata')
  })

  it('takes 10 registrations an hour from one IP', async () => {
    const test = await setup()
    for (let i = 0; i < 10; i++) expect((await register(test)).status).toBe(201)
    const blocked = await register(test)
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toBe('3600')
    expect((await register(test, {}, '198.51.100.4')).status).toBe(201)
    test.clock.now += HOUR
    expect((await register(test)).status).toBe(201)
  })
})

describe('GET /oauth/authorize', () => {
  it('sends a valid request to /conectar with the same query', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const query = authorizeQuery(client.client_id, pkce().challenge).toString()
    const res = await test.app.request(`${APP_URL}/oauth/authorize?${query}`)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/conectar?${query}`)
  })

  it('takes a request without scope, state or resource', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const query = authorizeQuery(client.client_id, pkce().challenge)
    for (const name of ['scope', 'state', 'resource']) query.delete(name)
    const res = await test.app.request(`${APP_URL}/oauth/authorize?${query}`)
    expect(res.headers.get('location')).toBe(`/conectar?${query}`)
  })

  it('shows a page, and never redirects, until the redirect_uri is trusted', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const good = authorizeQuery(client.client_id, pkce().challenge)
    const cases: [string, URLSearchParams][] = []
    const without = (name: string) => {
      const query = new URLSearchParams(good)
      query.delete(name)
      return query
    }
    const withValue = (name: string, value: string) => {
      const query = new URLSearchParams(good)
      query.set(name, value)
      return query
    }
    cases.push(['no client_id', without('client_id')])
    cases.push(['unknown client_id', withValue('client_id', crypto.randomUUID())])
    cases.push(['no redirect_uri', without('redirect_uri')])
    cases.push(['another redirect_uri', withValue('redirect_uri', 'https://evil.example.com/cb')])
    cases.push(['a longer redirect_uri', withValue('redirect_uri', `${REDIRECT}/mas`)])
    const twice = new URLSearchParams(good)
    twice.append('redirect_uri', REDIRECT)
    cases.push(['redirect_uri twice', twice])

    for (const [name, query] of cases) {
      const res = await test.app.request(`${APP_URL}/oauth/authorize?${query}`)
      expect(res.status, name).toBe(400)
      expect(res.headers.get('location'), name).toBeNull()
      expect(res.headers.get('content-type'), name).toContain('text/html')
      expect(res.headers.get('content-security-policy'), name).toContain("default-src 'self'")
      expect(res.headers.get('cache-control'), name).toContain('no-transform')
      const html = await res.text()
      expect(html, name).toContain('No se pudo conectar')
      expect(html, name).not.toContain('<script')
    }
  })

  it('sends every other error back to the client, with its state and iss', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const { challenge } = pkce()
    const cases: [Record<string, string | null>, string][] = [
      [{ response_type: null }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ code_challenge: null }, 'invalid_request'],
      [{ code_challenge_method: null }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: 'corto' }, 'invalid_request'],
      [{ scope: 'mcp admin' }, 'invalid_scope'],
      [{ resource: `${APP_URL}/api` }, 'invalid_target'],
    ]
    for (const [changes, error] of cases) {
      const query = authorizeQuery(client.client_id, challenge)
      for (const [name, value] of Object.entries(changes)) {
        if (value === null) query.delete(name)
        else query.set(name, value)
      }
      const res = await test.app.request(`${APP_URL}/oauth/authorize?${query}`)
      expect(res.status, JSON.stringify(changes)).toBe(302)
      const location = new URL(res.headers.get('location') ?? '')
      expect(`${location.origin}${location.pathname}`).toBe(REDIRECT)
      expect(location.searchParams.get('error'), JSON.stringify(changes)).toBe(error)
      expect(location.searchParams.get('state')).toBe('estado-123')
      expect(location.searchParams.get('iss')).toBe(APP_URL)
    }
  })
})

describe('«Conectar»: /api/oauth', () => {
  it('needs a session', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const res = await test.app.request(`${APP_URL}/api/oauth/client?client_id=${client.client_id}`)
    expect(res.status).toBe(401)
    const decision = await test.app.request(
      `${APP_URL}/api/oauth/authorize`,
      jsonInit('POST', {
        approve: true,
        query: authorizeQuery(client.client_id, pkce().challenge).toString(),
      }),
    )
    expect(decision.status).toBe(401)
  })

  it('names the client and the host the code goes to, or says what is wrong', async () => {
    const test = await setup()
    const named = await publicClient(test)
    const local = 'http://localhost:6274/oauth/callback'
    const unnamed = await publicClient(test, { client_name: undefined, redirect_uris: [local] })
    const ask = async (clientId: string, redirectUri: string | null = REDIRECT) => {
      const query = new URLSearchParams({ client_id: clientId })
      if (redirectUri !== null) query.set('redirect_uri', redirectUri)
      const res = await test.app.request(`${APP_URL}/api/oauth/client?${query}`, {
        headers: { cookie: test.cookie },
      })
      return { status: res.status, body: await res.json() }
    }
    expect(await ask(named.client_id)).toEqual({
      status: 200,
      body: {
        clientName: 'Claude',
        redirectHost: 'claude.example.com',
      } satisfies OAuthClientResponse,
    })
    expect((await ask(unnamed.client_id, local)).body).toEqual({
      clientName: 'App sin nombre',
      redirectHost: 'localhost:6274',
    })

    const unknown = await ask(crypto.randomUUID())
    expect(unknown.status).toBe(404)
    expect((unknown.body as ApiErrorBody).code).toBe('not_found')

    // Only a redirect_uri the client registered, exactly.
    for (const uri of [null, 'https://evil.example.com/cb', `${REDIRECT}/`, local]) {
      const answer = await ask(named.client_id, uri)
      expect(answer.status, String(uri)).toBe(400)
      expect(answer.body as ApiErrorBody).toMatchObject({
        code: 'bad_request',
        error: expect.stringContaining('redirect_uri'),
      })
    }
  })

  it('goes through the CSRF guard', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const query = authorizeQuery(client.client_id, pkce().challenge).toString()
    const res = await test.app.request(
      `${APP_URL}/api/oauth/authorize`,
      jsonInit(
        'POST',
        { approve: true, query },
        {
          cookie: test.cookie,
          origin: 'https://evil.example.com',
        },
      ),
    )
    expect(res.status).toBe(403)
  })

  it('«Cancelar» sends access_denied back, with the state', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const query = authorizeQuery(client.client_id, pkce().challenge).toString()
    const res = await decide(test, test.cookie, query, false)
    expect(res.status).toBe(200)
    const url = new URL(((await res.json()) as AuthorizeDecisionResponse).redirectTo)
    expect(url.searchParams.get('error')).toBe('access_denied')
    expect(url.searchParams.get('state')).toBe('estado-123')
    expect(url.searchParams.get('code')).toBeNull()
  })

  it('checks the request again: 400 before the redirect_uri, the client after', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const { challenge } = pkce()
    const bad = authorizeQuery(client.client_id, challenge, { redirect_uri: 'https://x.test/cb' })
    const res = await decide(test, test.cookie, bad.toString())
    expect(res.status).toBe(400)
    const body = (await res.json()) as ApiErrorBody
    expect(body.code).toBe('bad_request')
    expect(body.error).toContain('redirect_uri')

    const plain = authorizeQuery(client.client_id, challenge, { code_challenge_method: 'plain' })
    const back = await decide(test, test.cookie, `?${plain}`)
    expect(back.status).toBe(200)
    const url = new URL(((await back.json()) as AuthorizeDecisionResponse).redirectTo)
    expect(url.searchParams.get('error')).toBe('invalid_request')
    expect(url.searchParams.get('code')).toBeNull()

    const malformed = await test.app.request(
      `${APP_URL}/api/oauth/authorize`,
      jsonInit('POST', { approve: 'sí', query: 1 }, { cookie: test.cookie }),
    )
    expect(malformed.status).toBe(400)
  })

  it('keeps the query of the redirect_uri itself', async () => {
    const test = await setup()
    const withQuery = `${REDIRECT}?desde=compras`
    const client = await publicClient(test, { redirect_uris: [withQuery] })
    const query = authorizeQuery(client.client_id, pkce().challenge, { redirect_uri: withQuery })
    const res = await decide(test, test.cookie, query.toString())
    const url = new URL(((await res.json()) as AuthorizeDecisionResponse).redirectTo)
    expect(url.searchParams.get('desde')).toBe('compras')
    expect(url.searchParams.get('code')).toMatch(/^coc_[A-Za-z0-9_-]{43}$/)
  })
})

describe('POST /oauth/token', () => {
  it('exchanges a code for tokens, with no-store', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const { verifier, challenge } = pkce()
    const code = await approve(test, test.cookie, client.client_id, challenge)
    const res = await token(test, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      client_id: client.client_id,
      resource: MCP_URL,
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as TokenBody
    expect(body).toEqual({
      access_token: expect.stringMatching(/^coa_[A-Za-z0-9_-]{43}$/),
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: expect.stringMatching(/^cor_[A-Za-z0-9_-]{43}$/),
      scope: 'mcp',
    })
    // Only hashes in the database.
    const rows = await test.sql.query<{ token_hash: string }>('SELECT token_hash FROM oauth_tokens')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/)
      expect([body.access_token, body.refresh_token]).not.toContain(row.token_hash)
    }
  })

  it('refuses a wrong PKCE verifier, and the code still works with the right one', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const { verifier, challenge } = pkce()
    const code = await approve(test, test.cookie, client.client_id, challenge)
    const exchange = (codeVerifier: string) =>
      token(test, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: codeVerifier,
        client_id: client.client_id,
      })
    for (const wrong of [pkce().verifier, challenge, 'corto']) {
      const res = await exchange(wrong)
      expect(res.status).toBe(400)
      expect(((await res.json()) as OAuthError).error).toBe('invalid_grant')
    }
    expect((await exchange(verifier)).status).toBe(200)
  })

  it('refuses another redirect_uri, another client, an expired code and a made-up one', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const other = await publicClient(test)
    const { verifier, challenge } = pkce()
    const code = await approve(test, test.cookie, client.client_id, challenge)
    const base = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      client_id: client.client_id,
    }
    for (const form of [
      { ...base, redirect_uri: `${REDIRECT}/otra` },
      { ...base, client_id: other.client_id },
      { ...base, code: `coc_${'A'.repeat(43)}` },
    ]) {
      const res = await token(test, form)
      expect(res.status).toBe(400)
      expect(((await res.json()) as OAuthError).error).toBe('invalid_grant')
    }
    test.clock.now += 61_000
    expect((await token(test, base)).status).toBe(400)
  })

  it('revokes everything issued to the client when a code comes back a second time', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const { verifier, challenge } = pkce()
    const code = await approve(test, test.cookie, client.client_id, challenge)
    const form = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      client_id: client.client_id,
    }
    const first = (await (await token(test, form)).json()) as TokenBody
    expect((await mcp(test, bearer(first.access_token))).status).toBe(200)

    const again = await token(test, form)
    expect(again.status).toBe(400)
    expect(((await again.json()) as OAuthError).error).toBe('invalid_grant')
    expect((await mcp(test, bearer(first.access_token))).status).toBe(401)
    expect((await refresh(test, client.client_id, first.refresh_token)).status).toBe(400)
    expect(await connections(test, test.cookie)).toEqual([])
  })

  it('still catches a used code that comes back after it expired', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const { verifier, challenge } = pkce()
    const code = await approve(test, test.cookie, client.client_id, challenge)
    const form = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      client_id: client.client_id,
    }
    const first = (await (await token(test, form)).json()) as TokenBody
    test.clock.now += 10 * 60_000
    await new OAuthStore(test.sql, () => test.clock.now).deleteExpiredCodes()
    expect((await token(test, form)).status).toBe(400)
    expect((await mcp(test, bearer(first.access_token))).status).toBe(401)
  })

  it('rotates the refresh token on every use', async () => {
    const test = await setup()
    const { client, tokens } = await connectClient(test, test.cookie)
    test.clock.now += 2 * HOUR
    expect((await mcp(test, bearer(tokens.access_token))).status).toBe(401)

    const res = await refresh(test, client.client_id, tokens.refresh_token)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const next = (await res.json()) as TokenBody
    expect(next.refresh_token).not.toBe(tokens.refresh_token)
    expect(next.access_token).not.toBe(tokens.access_token)
    expect((await mcp(test, bearer(next.access_token))).status).toBe(200)

    const after = (await (
      await refresh(test, client.client_id, next.refresh_token)
    ).json()) as TokenBody
    expect((await mcp(test, bearer(after.access_token))).status).toBe(200)
  })

  it('revokes everything when a rotated refresh token comes back', async () => {
    const test = await setup()
    const { client, tokens } = await connectClient(test, test.cookie)
    const next = (await (
      await refresh(test, client.client_id, tokens.refresh_token)
    ).json()) as TokenBody

    const reused = await refresh(test, client.client_id, tokens.refresh_token)
    expect(reused.status).toBe(400)
    expect(((await reused.json()) as OAuthError).error).toBe('invalid_grant')
    expect((await mcp(test, bearer(next.access_token))).status).toBe(401)
    expect((await refresh(test, client.client_id, next.refresh_token)).status).toBe(400)
    expect(await connections(test, test.cookie)).toEqual([])
  })

  it('refuses a refresh token of another client, or an expired one', async () => {
    const test = await setup()
    const { client, tokens } = await connectClient(test, test.cookie)
    const other = await publicClient(test)
    expect((await refresh(test, other.client_id, tokens.refresh_token)).status).toBe(400)
    test.clock.now += 91 * DAY
    expect((await refresh(test, client.client_id, tokens.refresh_token)).status).toBe(400)
  })

  it('authenticates confidential clients with the secret, by Basic or in the form', async () => {
    const test = await setup()
    for (const method of ['client_secret_basic', 'client_secret_post']) {
      const client = (await (
        await register(test, { token_endpoint_auth_method: method })
      ).json()) as Registered
      const secret = client.client_secret ?? ''
      const { verifier, challenge } = pkce()
      const code = await approve(test, test.cookie, client.client_id, challenge)
      const form = {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      }
      const basic = `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString('base64')}`

      const noSecret = await token(test, { ...form, client_id: client.client_id })
      expect(noSecret.status).toBe(401)
      expect(((await noSecret.json()) as OAuthError).error).toBe('invalid_client')
      const wrongBasic = await token(test, form, {
        authorization: `Basic ${Buffer.from(`${client.client_id}:cocs_mal`).toString('base64')}`,
      })
      expect(wrongBasic.status).toBe(401)
      expect(wrongBasic.headers.get('www-authenticate')).toBe('Basic realm="compras"')

      const ok =
        method === 'client_secret_basic'
          ? await token(test, form, { authorization: basic })
          : await token(test, { ...form, client_id: client.client_id, client_secret: secret })
      expect(ok.status).toBe(200)
    }
  })

  it('answers the errors of RFC 6749 §5.2', async () => {
    const test = await setup()
    const client = await publicClient(test)
    const expectError = async (res: Response, status: number, error: string) => {
      expect(res.status).toBe(status)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(((await res.json()) as OAuthError).error).toBe(error)
    }
    await expectError(
      await token(test, { grant_type: 'authorization_code' }),
      401,
      'invalid_client',
    )
    await expectError(
      await token(test, { grant_type: 'authorization_code', client_id: crypto.randomUUID() }),
      401,
      'invalid_client',
    )
    await expectError(
      await token(test, { grant_type: 'client_credentials', client_id: client.client_id }),
      400,
      'unsupported_grant_type',
    )
    await expectError(await token(test, { client_id: client.client_id }), 400, 'invalid_request')
    await expectError(
      await token(test, { grant_type: 'authorization_code', client_id: client.client_id }),
      400,
      'invalid_request',
    )
    await expectError(
      await token(test, {
        grant_type: 'refresh_token',
        client_id: client.client_id,
        refresh_token: 'x',
        scope: 'admin',
      }),
      400,
      'invalid_scope',
    )
    await expectError(
      await token(test, {
        grant_type: 'refresh_token',
        client_id: client.client_id,
        refresh_token: 'x',
        resource: `${APP_URL}/otro`,
      }),
      400,
      'invalid_target',
    )
    const json = await test.app.request(`${APP_URL}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', client_id: client.client_id }),
    })
    await expectError(json, 400, 'invalid_request')
  })
})

describe('/mcp with an OAuth access token', () => {
  it('does the whole flow: register, «Permitir», token and tools/list with the SDK', async () => {
    const test = await setup()
    const { tokens } = await connectClient(test, test.cookie)

    const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: async (url, init) => {
        const target = new URL(String(url))
        const sent = new Headers(init?.headers)
        sent.set('host', target.host)
        return test.app.request(target.toString(), { ...init, headers: sent })
      },
      requestInit: { headers: bearer(tokens.access_token) },
    })
    const client = new Client({ name: 'pruebas', version: '1.0.0' })
    await client.connect(transport)
    onTestFinished(() => client.close())
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toContain('add_items')

    await client.callTool({ name: 'add_items', arguments: { items: [{ name: 'huevos' }] } })
    const list = await test.app.request(`${APP_URL}/api/list`, {
      headers: { cookie: test.cookie },
    })
    const snapshot = (await list.json()) as ListSnapshot
    expect(snapshot.items.map((item) => item.name)).toEqual(['Huevos'])
  })

  it('says 401 invalid_token to an expired, revoked, refresh or made-up token', async () => {
    const test = await setup()
    const { client, tokens } = await connectClient(test, test.cookie)
    const expectInvalid = async (credential: string) => {
      const res = await mcp(test, bearer(credential))
      expect(res.status).toBe(401)
      expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"')
    }
    expect((await mcp(test, bearer(tokens.access_token))).status).toBe(200)
    await expectInvalid(tokens.refresh_token)
    await expectInvalid(`coa_${'A'.repeat(43)}`)

    test.clock.now += HOUR
    await expectInvalid(tokens.access_token)

    const next = (await (
      await refresh(test, client.client_id, tokens.refresh_token)
    ).json()) as TokenBody
    expect((await mcp(test, bearer(next.access_token))).status).toBe(200)
    const res = await test.app.request(
      `${APP_URL}/api/connections/${client.client_id}`,
      jsonInit('DELETE', undefined, { cookie: test.cookie }),
    )
    expect(res.status).toBe(204)
    await expectInvalid(next.access_token)
  })

  it('counts refused OAuth tokens in the limit per IP', async () => {
    const test = await setup()
    const { tokens } = await connectClient(test, test.cookie)
    const from = (ip: string, credential: string) =>
      mcp(test, { 'cf-connecting-ip': ip, ...bearer(credential) })
    const invented = `coa_${'C'.repeat(43)}`
    for (let i = 0; i < 60; i++) expect((await from('203.0.113.7', invented)).status).toBe(401)
    expect((await from('203.0.113.7', invented)).status).toBe(429)
    // A valid token always gets in: Claude's apps share their IPs.
    expect((await from('203.0.113.7', tokens.access_token)).status).toBe(200)
  })
})

describe('the account', () => {
  it('a password change revokes the OAuth tokens and codes', async () => {
    const test = await setup()
    const { client, tokens } = await connectClient(test, test.cookie)
    const { challenge } = pkce()
    await approve(test, test.cookie, client.client_id, challenge)

    await test.sql.query(
      "UPDATE users SET password_hash = crypt('otra-contrasena-larga', gen_salt('bf', 4)) WHERE email = $1",
      ['ana@example.com'],
    )
    expect((await mcp(test, bearer(tokens.access_token))).status).toBe(401)
    expect((await refresh(test, client.client_id, tokens.refresh_token)).status).toBe(400)
    const [left] = await test.sql.query<{ codes: number; tokens: number }>(
      `SELECT (SELECT count(*)::int FROM oauth_codes) AS codes,
              (SELECT count(*)::int FROM oauth_tokens) AS tokens`,
    )
    expect(left).toEqual({ codes: 0, tokens: 0 })
  })

  it('keeps two accounts apart', async () => {
    const test = await setup()
    const bea = await test.register('bea@example.com')
    const { client, tokens } = await connectClient(test, test.cookie)

    expect(await connections(test, bea)).toEqual([])
    const res = await test.app.request(
      `${APP_URL}/api/connections/${client.client_id}`,
      jsonInit('DELETE', undefined, { cookie: bea }),
    )
    expect(res.status).toBe(404)
    expect((await mcp(test, bearer(tokens.access_token))).status).toBe(200)

    // Ana's token writes in Ana's list, never in Bea's.
    const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: async (url, init) => {
        const sent = new Headers(init?.headers)
        sent.set('host', 'compras.example.com')
        return test.app.request(String(url), { ...init, headers: sent })
      },
      requestInit: { headers: bearer(tokens.access_token) },
    })
    const mcpClient = new Client({ name: 'pruebas', version: '1.0.0' })
    await mcpClient.connect(transport)
    onTestFinished(() => mcpClient.close())
    await mcpClient.callTool({ name: 'add_items', arguments: { items: [{ name: 'café' }] } })
    const listOf = async (cookie: string) =>
      (await (
        await test.app.request(`${APP_URL}/api/list`, { headers: { cookie } })
      ).json()) as ListSnapshot
    expect((await listOf(test.cookie)).items).toHaveLength(1)
    expect((await listOf(bea)).items).toHaveLength(0)

    // Bea allowing the same client is her own connection.
    const { challenge, verifier } = pkce()
    const code = await approve(test, bea, client.client_id, challenge)
    const beaTokens = (await (
      await token(test, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        client_id: client.client_id,
      })
    ).json()) as TokenBody
    expect(await connections(test, bea)).toHaveLength(1)
    await test.app.request(
      `${APP_URL}/api/connections/${client.client_id}`,
      jsonInit('DELETE', undefined, { cookie: bea }),
    )
    expect((await mcp(test, bearer(beaTokens.access_token))).status).toBe(401)
    expect((await mcp(test, bearer(tokens.access_token))).status).toBe(200)
  })
})

describe('/api/connections', () => {
  it('lists each connected app once, newest first, with its first connection and last use', async () => {
    const test = await setup()
    const start = test.clock.now
    const first = await connectClient(test, test.cookie, { client_name: 'Claude' })
    test.clock.now += HOUR
    const second = await connectClient(test, test.cookie, { client_name: undefined })

    expect(await connections(test, test.cookie)).toEqual([
      {
        clientId: second.client.client_id,
        clientName: 'App sin nombre',
        connectedAt: new Date(start + HOUR).toISOString(),
        lastUsedAt: null,
      },
      {
        clientId: first.client.client_id,
        clientName: 'Claude',
        connectedAt: new Date(start).toISOString(),
        lastUsedAt: null,
      },
    ])

    // Rotating does not move «connected since»; using it on /mcp sets the last use.
    test.clock.now += HOUR
    const next = (await (
      await refresh(test, first.client.client_id, first.tokens.refresh_token)
    ).json()) as TokenBody
    test.clock.now += 1000
    expect((await mcp(test, bearer(next.access_token))).status).toBe(200)
    const usedAt = new Date(test.clock.now).toISOString()
    const listed = await connections(test, test.cookie)
    expect(listed.find((c) => c.clientId === first.client.client_id)).toMatchObject({
      connectedAt: new Date(start).toISOString(),
      lastUsedAt: usedAt,
    })

    // Written at most once a minute.
    test.clock.now += 30_000
    await mcp(test, bearer(next.access_token))
    const again = await connections(test, test.cookie)
    expect(again.find((c) => c.clientId === first.client.client_id)?.lastUsedAt).toBe(usedAt)
    test.clock.now += 30_000
    await mcp(test, bearer(next.access_token))
    const later = await connections(test, test.cookie)
    expect(later.find((c) => c.clientId === first.client.client_id)?.lastUsedAt).toBe(
      new Date(test.clock.now).toISOString(),
    )

    // The last use survives the cleanup of its expired access token.
    test.clock.now += 2 * HOUR
    await new OAuthStore(test.sql, () => test.clock.now).deleteExpiredTokens()
    const cleaned = await connections(test, test.cookie)
    expect(cleaned.find((c) => c.clientId === first.client.client_id)?.lastUsedAt).toBe(
      new Date(test.clock.now - 2 * HOUR).toISOString(),
    )
  })

  it('disconnects an app: 204, then 404', async () => {
    const test = await setup()
    const { client, tokens } = await connectClient(test, test.cookie)
    const remove = (clientId: string) =>
      test.app.request(
        `${APP_URL}/api/connections/${clientId}`,
        jsonInit('DELETE', undefined, { cookie: test.cookie }),
      )
    expect((await remove(client.client_id)).status).toBe(204)
    expect(await connections(test, test.cookie)).toEqual([])
    expect((await refresh(test, client.client_id, tokens.refresh_token)).status).toBe(400)
    expect((await remove(client.client_id)).status).toBe(404)
    expect((await remove('no-es-un-uuid')).status).toBe(404)
    expect((await remove(crypto.randomUUID())).status).toBe(404)
  })

  it('needs a session', async () => {
    const test = await setup()
    expect((await test.app.request(`${APP_URL}/api/connections`)).status).toBe(401)
  })

  it('stops listing an app whose refresh token expired', async () => {
    const test = await setup()
    await connectClient(test, test.cookie)
    test.clock.now += 90 * DAY
    // The session of 30 days ended long ago.
    expect(await connections(test, await test.login('ana@example.com'))).toEqual([])
  })
})

describe('locks against a revocation that runs at the same time', () => {
  /** The statements a store sends, in order, through a Sql that records them. */
  function recording(sql: Sql) {
    const log: string[] = []
    const wrap = (target: Sql): Sql => ({
      query: (text, params) => {
        log.push(text.replace(/\s+/g, ' ').trim())
        return target.query(text, params)
      },
      exec: (text) => target.exec(text),
      transaction: (fn) => target.transaction((tx) => fn(wrap(tx))),
      close: () => target.close(),
    })
    return { sql: wrap(sql), log }
  }
  const index = (log: string[], pattern: RegExp) => log.findIndex((line) => pattern.test(line))

  it('takes the account before the code or the token, and disconnect takes it for update', async () => {
    const test = await setup()
    const { sql, log } = recording(test.sql)
    const oauth = new OAuthStore(sql, () => test.clock.now)
    const client = await publicClient(test)
    const { verifier, challenge } = pkce()
    const code = await approve(test, test.cookie, client.client_id, challenge)
    const [user] = await test.sql.query<{ id: string }>('SELECT id FROM users')
    const userId = user?.id ?? ''

    const exchanged = await oauth.exchangeCode({
      code,
      clientId: client.client_id,
      redirectUri: REDIRECT,
      codeVerifier: verifier,
    })
    if (!exchanged.ok) throw new Error('exchange failed')
    const share = index(log, /FROM users WHERE id = \$1 FOR SHARE/)
    expect(share).toBeGreaterThanOrEqual(0)
    expect(share).toBeLessThan(index(log, /FROM oauth_codes .* FOR UPDATE/))

    log.length = 0
    expect(
      (
        await oauth.refresh({
          refreshToken: exchanged.tokens.refresh_token,
          clientId: client.client_id,
        })
      ).ok,
    ).toBe(true)
    const shareAgain = index(log, /FROM users WHERE id = \$1 FOR SHARE/)
    expect(shareAgain).toBeGreaterThanOrEqual(0)
    expect(shareAgain).toBeLessThan(index(log, /FROM oauth_tokens .* FOR UPDATE/))
    expect(shareAgain).toBeLessThan(index(log, /INSERT INTO oauth_tokens/))

    log.length = 0
    expect(await oauth.disconnect(userId, client.client_id)).toBe(true)
    const exclusive = index(log, /FROM users WHERE id = \$1 FOR UPDATE/)
    expect(exclusive).toBe(0)
    expect(exclusive).toBeLessThan(index(log, /UPDATE oauth_tokens SET revoked_at/))
  })
})

describe('cleanup', () => {
  it('removes expired codes and tokens, and nothing alive', async () => {
    const test = await setup()
    const oauth = new OAuthStore(test.sql, () => test.clock.now)
    await connectClient(test, test.cookie)
    const client = await publicClient(test)
    await approve(test, test.cookie, client.client_id, pkce().challenge)

    expect(await oauth.deleteExpiredCodes()).toBe(0)
    expect(await oauth.deleteExpiredTokens()).toBe(0)
    test.clock.now += HOUR
    expect(await oauth.deleteExpiredTokens()).toBe(1)
    // Codes stay a day past their expiry, to catch a replay.
    expect(await oauth.deleteExpiredCodes()).toBe(0)
    test.clock.now += DAY - HOUR
    expect(await oauth.deleteExpiredCodes()).toBe(0)
    test.clock.now += 61_000
    expect(await oauth.deleteExpiredCodes()).toBe(2)
    test.clock.now += 90 * DAY
    expect(await oauth.deleteExpiredTokens()).toBe(1)
  })
})
