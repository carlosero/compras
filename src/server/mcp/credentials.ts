import { PERSONAL_TOKEN_PREFIX } from '../../shared/tokens'
import type { SessionUser } from '../domain/accounts'
import type { OAuthStore } from '../domain/oauth'
import type { PersonalTokens } from '../domain/tokens'
import { ACCESS_TOKEN_PREFIX } from '../oauth/tokens'

/**
 * The credential a request to /mcp brings: `x-api-key` first, then
 * `Authorization: Bearer`. `x-api-key` wins because MCP clients manage
 * `Authorization` on their own and may put a bearer of theirs there, which
 * would hide the token the person set on purpose.
 */
export function presentedCredential(headers: Headers): string | null {
  const apiKey = headers.get('x-api-key')?.trim()
  if (apiKey) return apiKey
  const [scheme, ...rest] = (headers.get('authorization') ?? '').trim().split(/\s+/)
  const token = rest.join(' ')
  return scheme?.toLowerCase() === 'bearer' && token ? token : null
}

/** A prefix and 32 random bytes in base64url (see newToken). */
const WELL_FORMED = /^[a-z]+_[A-Za-z0-9_-]{43}$/

export interface CredentialDeps {
  tokens: PersonalTokens
  oauth: OAuthStore
}

/**
 * The account a credential opens, or null. The kind goes by the prefix, so
 * each one is a single lookup by hash; anything else does not reach the base.
 */
export async function resolveCredential(
  credential: string,
  deps: CredentialDeps,
): Promise<SessionUser | null> {
  if (!WELL_FORMED.test(credential)) return null
  if (credential.startsWith(PERSONAL_TOKEN_PREFIX)) return deps.tokens.verify(credential)
  if (credential.startsWith(ACCESS_TOKEN_PREFIX)) return deps.oauth.verifyAccessToken(credential)
  return null
}
