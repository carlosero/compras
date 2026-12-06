import {
  type CreatedTokenResponse,
  MAX_TOKENS_PER_ACCOUNT,
  PERSONAL_TOKEN_PREFIX,
  type PersonalTokenInfo,
} from '../../shared/tokens'
import { hashToken, newToken } from '../auth'
import type { Sql } from '../sql'
import { Accounts, type SessionUser } from './accounts'

/** When a token was last used is written at most this often, not on every request. */
export const LAST_USED_EVERY_MS = 60 * 1000

interface TokenRow {
  id: string
  name: string
  created_at: Date | string
  last_used_at: Date | string | null
}

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString()
}

function toInfo(row: TokenRow): PersonalTokenInfo {
  return {
    id: row.id,
    name: row.name,
    createdAt: iso(row.created_at),
    lastUsedAt: row.last_used_at === null ? null : iso(row.last_used_at),
  }
}

/** The personal tokens of each account. The token itself is never kept: only its SHA-256. */
export class PersonalTokens {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => number = Date.now,
  ) {}

  private timestamp(): string {
    return new Date(this.now()).toISOString()
  }

  async list(userId: string): Promise<PersonalTokenInfo[]> {
    const rows = await this.sql.query<TokenRow>(
      `SELECT id, name, created_at, last_used_at
         FROM personal_tokens
        WHERE user_id = $1
        ORDER BY created_at DESC, id`,
      [userId],
    )
    return rows.map(toInfo)
  }

  /** A new token, returned this once; or `too_many` past the limit of each account. */
  async create(userId: string, name: string): Promise<CreatedTokenResponse | 'too_many'> {
    return this.sql.transaction(async (tx) => {
      // Two creations of one account at once wait for each other, so the limit holds.
      await tx.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId])
      const [count] = await tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM personal_tokens WHERE user_id = $1',
        [userId],
      )
      if (Number(count?.n ?? 0) >= MAX_TOKENS_PER_ACCOUNT) return 'too_many'
      const token = newToken(PERSONAL_TOKEN_PREFIX)
      const [row] = await tx.query<TokenRow>(
        `INSERT INTO personal_tokens (user_id, name, token_hash, created_at)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, created_at, last_used_at`,
        [userId, name, hashToken(token), this.timestamp()],
      )
      if (!row) throw new Error('INSERT returned no token')
      return { ...toInfo(row), token }
    })
  }

  /** Revokes a token of the account. false if it does not exist (or is not its own). */
  async revoke(userId: string, id: string): Promise<boolean> {
    const rows = await this.sql.query<{ id: string }>(
      'DELETE FROM personal_tokens WHERE user_id = $1 AND id = $2 RETURNING id',
      [userId, id],
    )
    return rows.length > 0
  }

  /** The account a token belongs to, if it exists; it notes that it was used. */
  async verify(token: string): Promise<SessionUser | null> {
    const [row] = await this.sql.query<{
      id: string
      user_id: string
      email: string
      list_id: string | null
      last_used_at: Date | string | null
    }>(
      `SELECT t.id, t.user_id, u.email, l.id AS list_id, t.last_used_at
         FROM personal_tokens t
         JOIN users u ON u.id = t.user_id
         LEFT JOIN lists l ON l.user_id = u.id
        WHERE t.token_hash = $1`,
      [hashToken(token)],
    )
    if (!row) return null
    const lastUsed = row.last_used_at === null ? null : Date.parse(iso(row.last_used_at))
    if (lastUsed === null || this.now() - lastUsed >= LAST_USED_EVERY_MS) {
      await this.sql.query('UPDATE personal_tokens SET last_used_at = $2 WHERE id = $1', [
        row.id,
        this.timestamp(),
      ])
    }
    return {
      id: row.user_id,
      email: row.email,
      listId: row.list_id ?? (await new Accounts(this.sql, this.now).listOf(row.user_id)),
    }
  }
}
