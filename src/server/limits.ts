/** In-memory limits: the app runs in a single container. */

export interface LimitRule {
  /** Events allowed within the window; reaching it blocks the key. */
  max: number
  windowMs: number
  blockMs: number
}

export type LimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number }

interface KeyState {
  events: number[]
  blockedUntil: number
}

/** Counts events per key (an IP or an email) and blocks the key when they pile up. */
export class RateLimiter {
  private readonly keys = new Map<string, KeyState>()

  constructor(private readonly rule: LimitRule) {}

  check(key: string, now: number): LimitDecision {
    this.prune(now)
    const state = this.keys.get(key)
    if (state && state.blockedUntil > now) {
      return { allowed: false, retryAfterSeconds: Math.ceil((state.blockedUntil - now) / 1000) }
    }
    return { allowed: true }
  }

  hit(key: string, now: number): void {
    const state = this.keys.get(key) ?? { events: [], blockedUntil: 0 }
    state.events = state.events.filter((t) => t > now - this.rule.windowMs)
    state.events.push(now)
    if (state.events.length >= this.rule.max) {
      state.blockedUntil = now + this.rule.blockMs
      state.events = []
    }
    this.keys.set(key, state)
  }

  clear(key: string): void {
    this.keys.delete(key)
  }

  private prune(now: number): void {
    for (const [key, state] of this.keys) {
      state.events = state.events.filter((t) => t > now - this.rule.windowMs)
      if (state.events.length === 0 && state.blockedUntil <= now) this.keys.delete(key)
    }
  }
}

const MINUTE = 60 * 1000

export interface AuthLimiters {
  /** Failed logins from one IP: 5 in 15 minutes block it for 15 minutes. */
  loginByIp: RateLimiter
  /** Failed logins on one account: 10 in 15 minutes block it for 15 minutes. */
  loginByAccount: RateLimiter
  /** New accounts from one IP: 3 in an hour block it for an hour. */
  signupByIp: RateLimiter
  /**
   * Credentials /mcp refused from one IP: 60 in 10 minutes and, for 10
   * minutes, the refused ones from that IP get 429. Valid ones always pass.
   */
  mcpFailedByIp: RateLimiter
  /** OAuth clients registered from one IP: 10 in an hour block it for an hour. */
  oauthRegisterByIp: RateLimiter
}

export function defaultAuthLimiters(): AuthLimiters {
  return {
    loginByIp: new RateLimiter({ max: 5, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE }),
    loginByAccount: new RateLimiter({ max: 10, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE }),
    signupByIp: new RateLimiter({ max: 3, windowMs: 60 * MINUTE, blockMs: 60 * MINUTE }),
    mcpFailedByIp: new RateLimiter({ max: 60, windowMs: 10 * MINUTE, blockMs: 10 * MINUTE }),
    oauthRegisterByIp: new RateLimiter({ max: 10, windowMs: 60 * MINUTE, blockMs: 60 * MINUTE }),
  }
}
