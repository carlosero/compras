import { OAUTH_SCOPE } from '../../shared/oauth'
import type { ClientAuthMethod, NewClient } from '../domain/oauth'

// Dynamic client registration (RFC 7591). It is open on purpose: that is what
// lets Claude connect with nothing but the address. A client_id opens nothing
// by itself (every connection still needs «Permitir» and PKCE), so the field
// that matters is redirect_uris: where codes may go. It is checked hard here
// and matched exactly at /oauth/authorize.

export const GRANT_TYPES = ['authorization_code', 'refresh_token'] as const
export const AUTH_METHODS: readonly ClientAuthMethod[] = [
  'none',
  'client_secret_post',
  'client_secret_basic',
]

const MAX_REDIRECT_URIS = 10
const MAX_URI_LENGTH = 2000
const MAX_NAME_LENGTH = 100

/** An RFC 7591 §3.2.2 error body. */
export interface RegistrationError {
  error: 'invalid_redirect_uri' | 'invalid_client_metadata'
  error_description: string
}

/**
 * https, or http only on the machine itself (RFC 8252 §7.3: native apps listen
 * on localhost); never a fragment (RFC 6749 §3.1.2). Anything else (custom
 * schemes, javascript:, relative paths) is refused.
 */
export function isAllowedRedirectUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URI_LENGTH) {
    return false
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  // Whitespace, control characters and backslashes read one way and parse
  // another (`https://evil.example\@good.example/`, `http:/\localhost/cb`).
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point.
  if (/[\s\u0000-\u001f\u007f\\]/.test(value)) return false
  if (value.includes('#') || url.username || url.password) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
}

/** The name as it will be shown: one line, no control characters, at most 100 characters. */
function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point.
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return name ? Array.from(name).slice(0, MAX_NAME_LENGTH).join('').trim() : null
}

function metadataError(description: string): { ok: false; error: RegistrationError } {
  return { ok: false, error: { error: 'invalid_client_metadata', error_description: description } }
}

function redirectError(description: string): { ok: false; error: RegistrationError } {
  return { ok: false, error: { error: 'invalid_redirect_uri', error_description: description } }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

/** A registration request checked: what to keep, or the RFC 7591 error. */
export function validateRegistration(
  body: unknown,
): { ok: true; client: NewClient } | { ok: false; error: RegistrationError } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return metadataError('Se esperaba un objeto JSON con los datos del cliente.')
  }
  const raw = body as Record<string, unknown>

  const uris = raw.redirect_uris
  if (!isStringArray(uris) || uris.length === 0) {
    return redirectError('Falta redirect_uris: una lista con al menos una dirección.')
  }
  if (uris.length > MAX_REDIRECT_URIS) {
    return redirectError(`Como mucho ${MAX_REDIRECT_URIS} direcciones en redirect_uris.`)
  }
  if (!uris.every(isAllowedRedirectUri)) {
    return redirectError(
      'Cada redirect_uri tiene que ser https (o http en localhost o 127.0.0.1), sin fragmento.',
    )
  }

  const grantTypes = raw.grant_types ?? [...GRANT_TYPES]
  if (
    !isStringArray(grantTypes) ||
    !grantTypes.includes('authorization_code') ||
    !grantTypes.every((grant) => (GRANT_TYPES as readonly string[]).includes(grant))
  ) {
    return metadataError('grant_types admite authorization_code y refresh_token.')
  }

  const responseTypes = raw.response_types ?? ['code']
  if (
    !isStringArray(responseTypes) ||
    responseTypes.length === 0 ||
    !responseTypes.every((type) => type === 'code')
  ) {
    return metadataError('response_types solo admite code.')
  }

  // RFC 7591 §2: without one, client_secret_basic.
  const method = raw.token_endpoint_auth_method ?? 'client_secret_basic'
  if (typeof method !== 'string' || !(AUTH_METHODS as readonly string[]).includes(method)) {
    return metadataError(
      'token_endpoint_auth_method admite none, client_secret_post y client_secret_basic.',
    )
  }

  if (raw.scope !== undefined) {
    const scopes = typeof raw.scope === 'string' ? raw.scope.split(' ').filter(Boolean) : null
    if (!scopes?.every((scope) => scope === OAUTH_SCOPE)) {
      return metadataError(`El único scope es ${OAUTH_SCOPE}.`)
    }
  }

  return {
    ok: true,
    client: {
      clientName: cleanName(raw.client_name),
      redirectUris: [...new Set(uris)],
      authMethod: method as ClientAuthMethod,
    },
  }
}

/** The client's credentials in a token request: HTTP Basic or the form (RFC 6749 §2.3.1). */
export type PresentedClient =
  | { ok: true; clientId: string; secret: string | null; basic: boolean }
  | { ok: false; basic: boolean }

export function presentedClient(
  authorization: string | undefined,
  form: URLSearchParams,
): PresentedClient {
  const formId = form.get('client_id')
  const formSecret = form.get('client_secret')
  const [scheme, encoded] = (authorization ?? '').trim().split(/\s+/)
  if (scheme?.toLowerCase() === 'basic' && encoded) {
    let decoded: string
    try {
      decoded = Buffer.from(encoded, 'base64').toString('utf8')
    } catch {
      return { ok: false, basic: true }
    }
    const colon = decoded.indexOf(':')
    if (colon < 0) return { ok: false, basic: true }
    let clientId: string
    let secret: string
    try {
      // Both halves are form-encoded inside Basic.
      clientId = decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, ' '))
      secret = decodeURIComponent(decoded.slice(colon + 1).replace(/\+/g, ' '))
    } catch {
      return { ok: false, basic: true }
    }
    // Two ways at once, or two different clients, is not a client we can trust.
    if (!clientId || formSecret !== null || (formId !== null && formId !== clientId)) {
      return { ok: false, basic: true }
    }
    return { ok: true, clientId, secret, basic: true }
  }
  if (!formId) return { ok: false, basic: false }
  return { ok: true, clientId: formId, secret: formSecret, basic: false }
}
