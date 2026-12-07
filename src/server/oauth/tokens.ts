import { createHash } from 'node:crypto'

// The credentials of OAuth: 32 random bytes in base64url after a prefix (see
// newToken in auth.ts). The prefix says what each one is, so /mcp needs a
// single lookup; the database keeps only their SHA-256.
export const CODE_PREFIX = 'coc_'
export const ACCESS_TOKEN_PREFIX = 'coa_'
export const REFRESH_TOKEN_PREFIX = 'cor_'
export const CLIENT_SECRET_PREFIX = 'cocs_'

/** An authorization code works once, within a minute. */
export const CODE_TTL_MS = 60 * 1000
/** Access tokens are short: the refresh token gets a new one. */
export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000
export const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000

/** The protected resource (RFC 8707 and RFC 9728): the MCP. */
export function mcpResource(appUrl: string): string {
  return `${appUrl}/mcp`
}

/** An S256 challenge is the SHA-256 of the verifier in base64url: 43 characters. */
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/

export function isS256Challenge(value: string): boolean {
  return S256_CHALLENGE.test(value)
}

/** RFC 7636 §4.1: 43 to 128 unreserved characters. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/

/**
 * Whether a code_verifier matches the challenge of its code. S256 only:
 * `plain` would let whoever sees the code redeem it.
 */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!VERIFIER.test(verifier)) return false
  return createHash('sha256').update(verifier, 'ascii').digest('base64url') === challenge
}
