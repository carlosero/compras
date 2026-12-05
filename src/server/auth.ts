import { createHash, randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { PASSWORD_MAX_BYTES, passwordBytes } from '../shared/account'

export const SESSION_COOKIE = 'compras_session'
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** A session is extended (and its cookie sent again) at most once a day. */
export const SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000

/** bcrypt cost in production. Same as `gen_salt('bf', 12)` in a SQL reset. */
export const BCRYPT_COST = 12

// ---- Passwords --------------------------------------------------------------

/** bcrypt hash (`$2b$…`). The `$2a$` hashes of pgcrypto's `crypt()` verify too. */
export function hashPassword(password: string, cost = BCRYPT_COST): Promise<string> {
  return bcrypt.hash(password, cost)
}

const dummyHashes = new Map<number, Promise<string>>()

/**
 * Compares a password with a stored hash. Without a hash (unknown email) it
 * still runs bcrypt against a throwaway hash, so both cases take about as long.
 */
export async function verifyPassword(
  password: string,
  hash: string | null,
  cost = BCRYPT_COST,
): Promise<boolean> {
  let target = hash
  if (target === null) {
    let dummy = dummyHashes.get(cost)
    if (!dummy) {
      dummy = bcrypt.hash(randomBytes(16).toString('hex'), cost)
      dummyHashes.set(cost, dummy)
    }
    target = await dummy
  }
  // bcrypt ignores bytes beyond 72: a longer password could match a shorter one.
  const tooLong = passwordBytes(password) > PASSWORD_MAX_BYTES
  const matches = await bcrypt.compare(password, target).catch(() => false)
  return hash !== null && !tooLong && matches
}

// ---- Random tokens -------------------------------------------------------------

/** 32 random bytes in base64url, with an optional prefix (`cpat_`, `coa_`…). */
export function newToken(prefix = ''): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`
}

/** Tokens are stored only as their SHA-256. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/

export function isWellFormedSessionToken(value: string | undefined): value is string {
  return value !== undefined && SESSION_TOKEN.test(value)
}
