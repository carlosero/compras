import { hashToken, newToken, SESSION_TTL_MS } from '../auth'
import type { Sql } from '../sql'

/** Who is calling: the account and its list (one per account in the v1). */
export interface SessionUser {
  id: string
  email: string
  listId: string
}

export interface UserWithPassword {
  id: string
  email: string
  passwordHash: string
}

export interface ActiveSession {
  user: SessionUser
  tokenHash: string
  expiresAt: number
}

/** Postgres error code for a UNIQUE violation. */
const UNIQUE_VIOLATION = '23505'

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  )
}

/** Users, their sessions and their list. Emails arrive already normalized. */
export class Accounts {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => number = Date.now,
  ) {}

  private timestamp(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString()
  }

  /** Creates the user and its list together, or says the email is taken. */
  async createUser(email: string, passwordHash: string): Promise<SessionUser | 'email_taken'> {
    try {
      return await this.sql.transaction(async (tx) => {
        const [user] = await tx.query<{ id: string; email: string }>(
          `INSERT INTO users (email, password_hash, created_at)
           VALUES ($1, $2, $3)
           RETURNING id, email`,
          [email, passwordHash, this.timestamp()],
        )
        if (!user) throw new Error('INSERT returned no user')
        const [list] = await tx.query<{ id: string }>(
          'INSERT INTO lists (user_id, created_at) VALUES ($1, $2) RETURNING id',
          [user.id, this.timestamp()],
        )
        if (!list) throw new Error('INSERT returned no list')
        return { id: user.id, email: user.email, listId: list.id }
      })
    } catch (error) {
      if (isUniqueViolation(error)) return 'email_taken'
      throw error
    }
  }

  /** For the development account: creates it only if it does not exist. */
  async ensureUser(email: string, passwordHash: string): Promise<boolean> {
    const existing = await this.findUserByEmail(email)
    if (existing) return false
    return (await this.createUser(email, passwordHash)) !== 'email_taken'
  }

  async findUserByEmail(email: string): Promise<UserWithPassword | null> {
    const [row] = await this.sql.query<{ id: string; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM users WHERE email = $1',
      [email],
    )
    return row ? { id: row.id, email: row.email, passwordHash: row.password_hash } : null
  }

  /**
   * The list of an account. An account made by hand in psql has none yet:
   * it gets one the first time it is needed.
   */
  async listOf(userId: string): Promise<string> {
    const [row] = await this.sql.query<{ id: string }>(
      `INSERT INTO lists (user_id, created_at) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING id`,
      [userId, this.timestamp()],
    )
    if (!row) throw new Error('No list for the account')
    return row.id
  }

  async recordLogin(userId: string): Promise<void> {
    await this.sql.query('UPDATE users SET last_login_at = $2 WHERE id = $1', [
      userId,
      this.timestamp(),
    ])
  }

  /** Starts a session and returns the token for the cookie (only its hash is kept). */
  async createSession(userId: string): Promise<string> {
    const token = newToken()
    await this.sql.query(
      `INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [hashToken(token), userId, this.timestamp(), this.timestamp(SESSION_TTL_MS)],
    )
    return token
  }

  /** The session behind a cookie token, if it exists and has not expired. */
  async findSession(token: string): Promise<ActiveSession | null> {
    const tokenHash = hashToken(token)
    const [row] = await this.sql.query<{
      user_id: string
      email: string
      list_id: string | null
      expires_at: Date | string
    }>(
      `SELECT s.user_id, u.email, l.id AS list_id, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN lists l ON l.user_id = u.id
        WHERE s.token_hash = $1 AND s.expires_at > $2`,
      [tokenHash, this.timestamp()],
    )
    if (!row) return null
    return {
      user: {
        id: row.user_id,
        email: row.email,
        listId: row.list_id ?? (await this.listOf(row.user_id)),
      },
      tokenHash,
      expiresAt: new Date(row.expires_at).getTime(),
    }
  }

  /** Moves the expiry to 30 days from now. Returns the new expiry. */
  async renewSession(tokenHash: string): Promise<number> {
    const expiresAt = this.now() + SESSION_TTL_MS
    await this.sql.query('UPDATE sessions SET expires_at = $2 WHERE token_hash = $1', [
      tokenHash,
      new Date(expiresAt).toISOString(),
    ])
    return expiresAt
  }

  async deleteSession(token: string): Promise<void> {
    await this.sql.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)])
  }

  /** Housekeeping: expired sessions are useless, so they go. Returns how many. */
  async deleteExpiredSessions(): Promise<number> {
    const rows = await this.sql.query<{ token_hash: string }>(
      'DELETE FROM sessions WHERE expires_at <= $1 RETURNING token_hash',
      [this.timestamp()],
    )
    return rows.length
  }
}
