import { OAUTH_SCOPE } from '../../shared/oauth'
import type { OAuthStore, TokenPair } from '../domain/oauth'
import { presentedClient } from './clients'
import { mcpResource } from './tokens'

// POST /oauth/token (RFC 6749 §3.2): authorization_code and refresh_token.
// Every refresh token comes from a code exchanged with PKCE, so both grants
// are covered by it. The replays that revoke are in domain/oauth.ts.

/** An RFC 6749 §5.2 error. */
export interface TokenError {
  error:
    | 'invalid_request'
    | 'invalid_client'
    | 'invalid_grant'
    | 'unsupported_grant_type'
    | 'invalid_scope'
    | 'invalid_target'
  error_description: string
}

export type TokenAnswer =
  | { status: 200; body: TokenPair }
  | { status: 400; body: TokenError }
  /** invalid_client; `basic` when the client tried HTTP Basic (it then gets a challenge). */
  | { status: 401; body: TokenError; basic: boolean }

const PARAMETERS = [
  'grant_type',
  'code',
  'redirect_uri',
  'code_verifier',
  'refresh_token',
  'scope',
  'resource',
  'client_id',
  'client_secret',
]

function bad(error: TokenError['error'], description: string): TokenAnswer {
  return { status: 400, body: { error, error_description: description } }
}

export async function answerTokenRequest(input: {
  contentType: string | undefined
  authorization: string | undefined
  body: string
  oauth: OAuthStore
  appUrl: string
}): Promise<TokenAnswer> {
  if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(input.contentType ?? '')) {
    return bad('invalid_request', 'Se esperaba application/x-www-form-urlencoded.')
  }
  const form = new URLSearchParams(input.body)
  const repeated = PARAMETERS.find((name) => form.getAll(name).length > 1)
  if (repeated) return bad('invalid_request', `El parámetro ${repeated} va más de una vez.`)

  const presented = presentedClient(input.authorization, form)
  const client = presented.ok
    ? await input.oauth.authenticateClient(presented.clientId, presented.secret)
    : null
  if (!client) {
    return {
      status: 401,
      basic: presented.basic,
      body: { error: 'invalid_client', error_description: 'No se reconoce al cliente.' },
    }
  }

  const resource = form.get('resource')
  if (resource !== null && resource !== mcpResource(input.appUrl)) {
    return bad('invalid_target', `El único resource es ${mcpResource(input.appUrl)}.`)
  }
  const scope = form.get('scope')
  if (scope !== null && !scope.split(' ').every((entry) => entry === OAUTH_SCOPE)) {
    return bad('invalid_scope', `El único scope es ${OAUTH_SCOPE}.`)
  }

  const grantType = form.get('grant_type')
  if (grantType === 'authorization_code') {
    const code = form.get('code')
    const redirectUri = form.get('redirect_uri')
    const codeVerifier = form.get('code_verifier')
    if (!code || !redirectUri || !codeVerifier) {
      return bad('invalid_request', 'Faltan code, redirect_uri o code_verifier.')
    }
    const outcome = await input.oauth.exchangeCode({
      code,
      clientId: client.clientId,
      redirectUri,
      codeVerifier,
    })
    return outcome.ok
      ? { status: 200, body: outcome.tokens }
      : bad('invalid_grant', outcome.description)
  }

  if (grantType === 'refresh_token') {
    const refreshToken = form.get('refresh_token')
    if (!refreshToken) return bad('invalid_request', 'Falta refresh_token.')
    const outcome = await input.oauth.refresh({ refreshToken, clientId: client.clientId })
    return outcome.ok
      ? { status: 200, body: outcome.tokens }
      : bad('invalid_grant', outcome.description)
  }

  if (!grantType) return bad('invalid_request', 'Falta grant_type.')
  return bad('unsupported_grant_type', 'grant_type admite authorization_code y refresh_token.')
}
