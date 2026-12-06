import { describe, expect, it } from 'vitest'
import { MCP_RATE_LIMIT, TokenBuckets } from './rateLimit'

const START = Date.UTC(2026, 11, 5, 12)

describe('the MCP limit per account', () => {
  it('lets a burst of 60 through, then one per second', () => {
    const buckets = new TokenBuckets(MCP_RATE_LIMIT)
    for (let i = 0; i < 60; i++) expect(buckets.take('ana', START)).toEqual({ allowed: true })
    expect(buckets.take('ana', START)).toEqual({ allowed: false, retryAfterSeconds: 1 })
    expect(buckets.take('ana', START + 500)).toEqual({ allowed: false, retryAfterSeconds: 1 })
    expect(buckets.take('ana', START + 1_000)).toEqual({ allowed: true })
    expect(buckets.take('ana', START + 1_000)).toEqual({ allowed: false, retryAfterSeconds: 1 })
  })

  it('refills up to the burst while the account rests', () => {
    const buckets = new TokenBuckets({ capacity: 3, refillPerSecond: 1 })
    for (let i = 0; i < 3; i++) buckets.take('ana', START)
    expect(buckets.take('ana', START).allowed).toBe(false)
    // An hour later there are 3 again, not 3600.
    const later = START + 60 * 60 * 1000
    for (let i = 0; i < 3; i++) expect(buckets.take('ana', later).allowed).toBe(true)
    expect(buckets.take('ana', later).allowed).toBe(false)
  })

  it('counts each account on its own', () => {
    const buckets = new TokenBuckets({ capacity: 1, refillPerSecond: 1 })
    expect(buckets.take('ana', START).allowed).toBe(true)
    expect(buckets.take('ana', START).allowed).toBe(false)
    expect(buckets.take('luis', START).allowed).toBe(true)
  })

  it('says how long to wait when the refill is slow', () => {
    const buckets = new TokenBuckets({ capacity: 1, refillPerSecond: 0.25 })
    buckets.take('ana', START)
    expect(buckets.take('ana', START)).toEqual({ allowed: false, retryAfterSeconds: 4 })
    expect(buckets.take('ana', START + 3_000)).toEqual({ allowed: false, retryAfterSeconds: 1 })
  })

  it('forgets the accounts that rested long enough', () => {
    const buckets = new TokenBuckets({ capacity: 2, refillPerSecond: 1 })
    buckets.take('ana', START)
    buckets.take('luis', START)
    expect(buckets.size).toBe(2)
    buckets.take('eva', START + 10 * 60 * 1000)
    expect(buckets.size).toBe(1)
  })
})
