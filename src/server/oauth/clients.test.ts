import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isAllowedRedirectUri, presentedClient, validateRegistration } from './clients'
import { isS256Challenge, verifyPkce } from './tokens'

describe('isAllowedRedirectUri', () => {
  it.each([
    'https://claude.example.com/api/mcp/auth_callback',
    'https://claude.example.com/callback?from=compras',
    'http://localhost:6274/oauth/callback',
    'http://127.0.0.1:33418/',
  ])('takes %s', (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(true)
  })

  it.each([
    'http://claude.example.com/callback',
    'http://localhost.example.com/callback',
    'http://[::1]:8080/callback',
    'https://claude.example.com/callback#fragmento',
    'https://usuario:clave@claude.example.com/callback',
    'javascript:alert(1)',
    'claude://callback',
    '/callback',
    '',
    `https://claude.example.com/${'a'.repeat(2000)}`,
    // They read one way and parse another.
    'https://evil.example.com\\@claude.example.com/',
    'http:/\\localhost/cb',
    'https://claude.example.com/call back',
    ' https://claude.example.com/callback',
    'https://claude.example.com/callback\t',
    'https://claude.example.com/\ncallback',
    'https://claude.example.com/\u0000',
    'https://claude.example.com/\u007f',
  ])('refuses %j', (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(false)
  })
})

describe('validateRegistration', () => {
  const valid = { redirect_uris: ['https://claude.example.com/callback'] }

  it('keeps the name tidy, the uris once, and defaults to client_secret_basic', () => {
    const result = validateRegistration({
      ...valid,
      redirect_uris: [...valid.redirect_uris, ...valid.redirect_uris],
      client_name: '  Claude\n  (escritorio)  ',
    })
    expect(result).toEqual({
      ok: true,
      client: {
        clientName: 'Claude (escritorio)',
        redirectUris: ['https://claude.example.com/callback'],
        authMethod: 'client_secret_basic',
      },
    })
  })

  it('cuts a long name and drops an empty one', () => {
    const long = validateRegistration({ ...valid, client_name: 'x'.repeat(300) })
    expect(long.ok && long.client.clientName).toHaveLength(100)
    const empty = validateRegistration({ ...valid, client_name: ' \u0000 ' })
    expect(empty.ok && empty.client.clientName).toBeNull()
  })

  it('answers invalid_redirect_uri for missing or disallowed redirect_uris', () => {
    for (const body of [
      {},
      { redirect_uris: [] },
      { redirect_uris: 'https://claude.example.com/callback' },
      { redirect_uris: ['http://claude.example.com/callback'] },
      { redirect_uris: Array.from({ length: 11 }, (_, i) => `https://a.example.com/${i}`) },
      { redirect_uris: ['https://evil.example.com\\@claude.example.com/'] },
    ]) {
      const result = validateRegistration(body)
      expect(result.ok).toBe(false)
      expect(!result.ok && result.error.error).toBe('invalid_redirect_uri')
    }
  })

  it('answers invalid_client_metadata for what it does not support', () => {
    for (const body of [
      null,
      [],
      'texto',
      { ...valid, grant_types: ['client_credentials'] },
      { ...valid, grant_types: ['refresh_token'] },
      { ...valid, response_types: ['token'] },
      { ...valid, token_endpoint_auth_method: 'private_key_jwt' },
      { ...valid, scope: 'mcp admin' },
    ]) {
      const result = validateRegistration(body)
      expect(!result.ok && result.error.error).toBe('invalid_client_metadata')
    }
  })
})

describe('presentedClient', () => {
  const basic = (id: string, secret: string) =>
    `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`

  it('reads HTTP Basic, form-encoded inside', () => {
    expect(presentedClient(basic('el cliente', 'cocs_a:b'), new URLSearchParams())).toEqual({
      ok: true,
      clientId: 'el cliente',
      secret: 'cocs_a:b',
      basic: true,
    })
  })

  it('reads the form', () => {
    const form = new URLSearchParams({ client_id: 'uno', client_secret: 'dos' })
    expect(presentedClient(undefined, form)).toEqual({
      ok: true,
      clientId: 'uno',
      secret: 'dos',
      basic: false,
    })
    expect(presentedClient(undefined, new URLSearchParams({ client_id: 'uno' }))).toMatchObject({
      ok: true,
      secret: null,
    })
  })

  it('refuses no client, a broken Basic, and two ways at once', () => {
    expect(presentedClient(undefined, new URLSearchParams()).ok).toBe(false)
    expect(presentedClient('Basic c2luLWRvcy1wdW50b3M=', new URLSearchParams()).ok).toBe(false)
    expect(
      presentedClient(basic('uno', 's'), new URLSearchParams({ client_secret: 'otro' })).ok,
    ).toBe(false)
    expect(presentedClient(basic('uno', 's'), new URLSearchParams({ client_id: 'dos' })).ok).toBe(
      false,
    )
  })
})

describe('PKCE', () => {
  const verifier = 'una-cadena-de-prueba-con-mas-de-cuarenta-y-tres-caracteres'
  const challenge = createHash('sha256').update(verifier).digest('base64url')

  it('accepts the verifier of an S256 challenge, and nothing else', () => {
    expect(isS256Challenge(challenge)).toBe(true)
    expect(verifyPkce(verifier, challenge)).toBe(true)
    expect(verifyPkce(`${verifier}x`, challenge)).toBe(false)
    // plain: the verifier itself as the challenge.
    expect(verifyPkce(verifier, verifier)).toBe(false)
    expect(verifyPkce('corto', createHash('sha256').update('corto').digest('base64url'))).toBe(
      false,
    )
  })

  it('takes only the shape of S256 as a challenge', () => {
    expect(isS256Challenge(verifier)).toBe(false)
    expect(isS256Challenge(`${challenge}=`)).toBe(false)
  })
})
