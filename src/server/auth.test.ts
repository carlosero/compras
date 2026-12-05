import { describe, expect, it } from 'vitest'
import { hashPassword, hashToken, isWellFormedSessionToken, newToken, verifyPassword } from './auth'
import { RateLimiter } from './limits'
import { makeTestDatabase, TEST_BCRYPT_COST } from './test-helpers'

describe('passwords', () => {
  it('verify against their own bcrypt hash and nothing else', async () => {
    const hash = await hashPassword('una-clave-larga', TEST_BCRYPT_COST)
    expect(hash).toMatch(/^\$2b\$04\$/)
    expect(await verifyPassword('una-clave-larga', hash, TEST_BCRYPT_COST)).toBe(true)
    expect(await verifyPassword('otra-clave-larga', hash, TEST_BCRYPT_COST)).toBe(false)
  })

  it('never verify without a hash, but still spend the time', async () => {
    expect(await verifyPassword('una-clave-larga', null, TEST_BCRYPT_COST)).toBe(false)
  })

  it("verify the hashes pgcrypto's crypt() makes, so the owner can reset them in psql", async () => {
    const sql = await makeTestDatabase()
    const [row] = await sql.query<{ hash: string }>(
      `SELECT crypt('la-nueva-clave', gen_salt('bf', ${TEST_BCRYPT_COST})) AS hash`,
    )
    expect(row?.hash).toMatch(/^\$2a\$/)
    expect(await verifyPassword('la-nueva-clave', row?.hash ?? null, TEST_BCRYPT_COST)).toBe(true)
  })
})

describe('tokens', () => {
  it('are 32 random bytes in base64url with their prefix, stored as SHA-256', () => {
    const token = newToken()
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(isWellFormedSessionToken(token)).toBe(true)
    expect(newToken('cpat_')).toMatch(/^cpat_[A-Za-z0-9_-]{43}$/)
    expect(newToken()).not.toBe(token)
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/)
    expect(hashToken(token)).toBe(hashToken(token))
  })

  it('reject cookies that cannot be ours', () => {
    expect(isWellFormedSessionToken(undefined)).toBe(false)
    expect(isWellFormedSessionToken('hola')).toBe(false)
    expect(isWellFormedSessionToken(`${'a'.repeat(42)}=`)).toBe(false)
  })
})

describe('RateLimiter', () => {
  it('blocks a key when it reaches the limit within the window, and only that key', () => {
    const limiter = new RateLimiter({ max: 3, windowMs: 1000, blockMs: 5000 })
    for (let i = 0; i < 3; i++) {
      expect(limiter.check('a', 100)).toEqual({ allowed: true })
      limiter.hit('a', 100)
    }
    expect(limiter.check('a', 200)).toEqual({ allowed: false, retryAfterSeconds: 5 })
    expect(limiter.check('b', 200)).toEqual({ allowed: true })
    expect(limiter.check('a', 5101)).toEqual({ allowed: true })
  })

  it('forgets events older than the window', () => {
    const limiter = new RateLimiter({ max: 2, windowMs: 1000, blockMs: 5000 })
    limiter.hit('a', 0)
    limiter.hit('a', 1500)
    expect(limiter.check('a', 1600)).toEqual({ allowed: true })
  })

  it('clears a key after a success', () => {
    const limiter = new RateLimiter({ max: 2, windowMs: 1000, blockMs: 5000 })
    limiter.hit('a', 0)
    limiter.clear('a')
    limiter.hit('a', 10)
    expect(limiter.check('a', 20)).toEqual({ allowed: true })
  })
})
