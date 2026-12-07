import { OAUTH_SCOPE } from '../../shared/oauth'
import type { OAuthClient, OAuthStore } from '../domain/oauth'
import { isS256Challenge, mcpResource } from './tokens'

// The request of /oauth/authorize, checked the same way when it arrives and
// again when «Permitir» or «Cancelar» sends it back from /conectar.
//
// What matters is where an error may go. Until the redirect_uri is known to be
// one the client registered, nothing can be sent there: that would make this
// an open redirector. Those errors get a page of their own. Once it is
// trusted, errors go back to the client (RFC 6749 §4.1.2.1), with its state.

export interface AuthorizeRequest {
  client: OAuthClient
  redirectUri: string
  codeChallenge: string
  state: string | null
  resource: string | null
}

export type AuthorizeValidation =
  | { kind: 'page'; message: string }
  | {
      kind: 'redirect'
      redirectUri: string
      state: string | null
      error: 'invalid_request' | 'unsupported_response_type' | 'invalid_scope' | 'invalid_target'
      description: string
    }
  | { kind: 'ok'; request: AuthorizeRequest }

/** Longer than this, a state is not a state: it is refused (and not sent back). */
const MAX_STATE_LENGTH = 1000

/** A parameter that comes once, or `repeated` (RFC 6749 §3.1: never more than once). */
function single(params: URLSearchParams, name: string): string | null | 'repeated' {
  const values = params.getAll(name)
  if (values.length > 1) return 'repeated'
  return values[0] ?? null
}

export async function validateAuthorizeRequest(
  params: URLSearchParams,
  deps: { oauth: OAuthStore; appUrl: string },
): Promise<AuthorizeValidation> {
  const clientId = single(params, 'client_id')
  if (!clientId || clientId === 'repeated') {
    return { kind: 'page', message: 'Falta saber qué app pide acceso (client_id).' }
  }
  const client = await deps.oauth.findClient(clientId)
  if (!client) {
    return {
      kind: 'page',
      message:
        'Esta app no está registrada en Compras. Quita el conector en la app y vuelve a añadirlo.',
    }
  }

  const redirectUri = single(params, 'redirect_uri')
  if (!redirectUri || redirectUri === 'repeated') {
    return { kind: 'page', message: 'Falta la dirección de vuelta (redirect_uri).' }
  }
  if (!client.redirectUris.includes(redirectUri)) {
    return {
      kind: 'page',
      message: 'La dirección de vuelta (redirect_uri) no es ninguna de las que registró esta app.',
    }
  }

  // From here on the redirect_uri is trusted: errors go back to the client.
  const rawState = single(params, 'state')
  const stateOk = rawState !== 'repeated' && (rawState?.length ?? 0) <= MAX_STATE_LENGTH
  const state = stateOk && rawState !== 'repeated' ? rawState : null
  const fail = (
    error: Extract<AuthorizeValidation, { kind: 'redirect' }>['error'],
    description: string,
  ): AuthorizeValidation => ({ kind: 'redirect', redirectUri, state, error, description })

  if (!stateOk) return fail('invalid_request', 'El parámetro state no es válido.')

  const responseType = single(params, 'response_type')
  if (responseType === 'repeated' || responseType === null) {
    return fail('invalid_request', 'Falta response_type=code.')
  }
  if (responseType !== 'code') {
    return fail('unsupported_response_type', 'Solo se admite response_type=code.')
  }

  // PKCE is required, for every client, and only with S256.
  const challenge = single(params, 'code_challenge')
  const method = single(params, 'code_challenge_method')
  if (challenge === null || challenge === 'repeated') {
    return fail('invalid_request', 'Falta code_challenge: PKCE es obligatorio.')
  }
  if (method !== 'S256') {
    return fail('invalid_request', 'code_challenge_method tiene que ser S256.')
  }
  if (!isS256Challenge(challenge)) {
    return fail('invalid_request', 'code_challenge no tiene la forma de un S256.')
  }

  const scope = single(params, 'scope')
  if (scope === 'repeated') return fail('invalid_scope', `El único scope es ${OAUTH_SCOPE}.`)
  if (scope !== null && !scope.split(' ').every((entry) => entry === OAUTH_SCOPE)) {
    return fail('invalid_scope', `El único scope es ${OAUTH_SCOPE}.`)
  }

  // RFC 8707: the only resource there is, the MCP.
  const resource = single(params, 'resource')
  if (resource === 'repeated' || (resource !== null && resource !== mcpResource(deps.appUrl))) {
    return fail('invalid_target', `El único resource es ${mcpResource(deps.appUrl)}.`)
  }

  return {
    kind: 'ok',
    request: { client, redirectUri, codeChallenge: challenge, state, resource },
  }
}

/**
 * The client's redirect_uri with the answer added to its own query, plus
 * `state` and `iss` (RFC 9207: which server answered).
 */
export function clientRedirect(
  redirectUri: string,
  answer: Record<string, string>,
  state: string | null,
  issuer: string,
): string {
  const url = new URL(redirectUri)
  for (const [name, value] of Object.entries(answer)) url.searchParams.set(name, value)
  if (state !== null) url.searchParams.set('state', state)
  url.searchParams.set('iss', issuer)
  return url.toString()
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * The page for an error that cannot go back to the client. No scripts and
 * only an inline style, which the Content Security Policy allows.
 */
export function errorPage(message: string): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>No se pudo conectar · Compras</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f5f1; --fg: #1c211d; --muted: #5b625b; --accent: #2d6a4a; }
  @media (prefers-color-scheme: dark) { :root { --bg: #131614; --fg: #eceee9; --muted: #a5aca4; --accent: #6cb58b; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg);
         font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 26rem; padding: 2rem 1.5rem; }
  h1 { font-size: 1.4rem; margin: 0 0 .75rem; }
  p { margin: 0 0 1rem; }
  .muted { color: var(--muted); }
  a { color: var(--accent); }
</style>
</head>
<body>
<main>
<h1>No se pudo conectar</h1>
<p>${escapeHtml(message)}</p>
<p class="muted">Vuelve a la app que te trajo aquí e inténtalo de nuevo.</p>
<p><a href="/">Ir a Compras</a></p>
</main>
</body>
</html>
`
}
