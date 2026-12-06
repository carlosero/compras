import type { LimitDecision } from '../limits'

export interface BucketRule {
  /** The most requests in a burst. */
  capacity: number
  /** How many come back each second, up to the capacity. */
  refillPerSecond: number
}

/** /mcp, per account: a burst of 60, then one per second. */
export const MCP_RATE_LIMIT: BucketRule = { capacity: 60, refillPerSecond: 1 }

/** Accounts at rest are forgotten at most this often (a full bucket is the same as none). */
const PRUNE_EVERY_MS = 60 * 1000

interface Bucket {
  tokens: number
  at: number
}

/**
 * A token bucket per key (an account), in memory: the app runs in a single
 * container. Each request takes one token; they come back with time.
 */
export class TokenBuckets {
  private readonly buckets = new Map<string, Bucket>()
  private prunedAt = Number.NEGATIVE_INFINITY

  constructor(private readonly rule: BucketRule) {}

  /** How many keys are being followed (for the tests). */
  get size(): number {
    return this.buckets.size
  }

  private tokens(bucket: Bucket | undefined, now: number): number {
    if (!bucket) return this.rule.capacity
    const refilled = ((now - bucket.at) / 1000) * this.rule.refillPerSecond
    return Math.min(this.rule.capacity, bucket.tokens + Math.max(0, refilled))
  }

  take(key: string, now: number): LimitDecision {
    this.prune(now)
    const tokens = this.tokens(this.buckets.get(key), now)
    if (tokens < 1) {
      this.buckets.set(key, { tokens, at: now })
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((1 - tokens) / this.rule.refillPerSecond)),
      }
    }
    this.buckets.set(key, { tokens: tokens - 1, at: now })
    return { allowed: true }
  }

  private prune(now: number): void {
    if (now - this.prunedAt < PRUNE_EVERY_MS) return
    this.prunedAt = now
    for (const [key, bucket] of this.buckets) {
      if (this.tokens(bucket, now) >= this.rule.capacity) this.buckets.delete(key)
    }
  }
}
