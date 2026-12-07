import { randomUUID, timingSafeEqual } from 'node:crypto'
import { type ConnectionInfo, OAUTH_SCOPE, UNNAMED_CLIENT } from '../../shared/oauth'
import { hashToken, newToken } from '../auth'
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_TTL_MS,
  CLIENT_SECRET_PREFIX,
  CODE_PREFIX,
  CODE_TTL_MS,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_MS,
  verifyPkce,
} from '../oauth/tokens'
import type { Sql } from '../sql'
import { Accounts, type SessionUser } from './accounts'
import { LAST_USED_EVERY_MS } from './tokens'

export type ClientAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic'

export interface OAuthClient {
  clientId: string
  /** null if it registered without one (see UNNAMED_CLIENT). */
  clientName: string | null
  redirectUris: string[]
  authMethod: ClientAuthMethod
  createdAt: string
}

export interface NewClient {
  clientName: string | null
  redirectUris: string[]
  authMethod: ClientAuthMethod
}

export interface RegisteredClient extends OAuthClient {
  /** Only for confidential clients, and only now: the database keeps its hash. */
  clientSecret: string | null
}

export interface NewCode {
  clientId: string
  userId: string
  redirectUri: string
  codeChallenge: string
  resource: string | null
}

/** The body of a successful token response (RFC 6749 §5.1). */
export interface TokenPair {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

/** Why a grant failed: always `invalid_grant` for the client (RFC 6749 §5.2). */
export type GrantOutcome = { ok: true; tokens: TokenPair } | { ok: false; description: string }

interface ClientRow {
  client_id: string
  client_name: string | null
  redirect_uris: unknown
  token_endpoint_auth_method: ClientAuthMethod
  secret_hash: string | null
  created_at: Date | string
}

interface CodeRow {
  client_id: string
  user_id: string
  redirect_uri: string
  code_challenge: string
  expires_at: Date | string
  used_at: Date | string | null
}

interface TokenRow {
  token_hash: string
  client_id: string
  user_id: string
  expires_at: Date | string
  revoked_at: Date | string | null
  rotated_at: Date | string | null
}

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString()
}

function ms(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value)
}

function toClient(row: ClientRow): OAuthClient {
  // pg parses jsonb; PGlite too. A string would be a driver returning it raw.
  const uris: unknown =
    typeof row.redirect_uris === 'string' ? JSON.parse(row.redirect_uris) : row.redirect_uris
  return {
    clientId: row.client_id,
    clientName: row.client_name,
    redirectUris: Array.isArray(uris) ? uris.filter((u): u is string => typeof u === 'string') : [],
    authMethod: row.token_endpoint_auth_method,
    createdAt: iso(row.created_at),
  }
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Used codes stay this long after they expire, to catch a replay. */
export const CODE_KEPT_AFTER_EXPIRY_MS = 24 * 60 * 60 * 1000

const INVALID_CODE = 'El código no vale: no existe, caducó o ya se usó.'
const INVALID_REFRESH = 'El refresh token no vale: no existe, caducó o se revocó.'

/**
 * The OAuth authorization server's data: clients, codes and tokens. Credentials
 * are never kept, only their SHA-256.
 *
 * Two replays revoke the whole grant (every token of that client for that
 * account): a code presented a second time, and a refresh token that was
 * already rotated. Either means the credential leaked, so whatever came from
 * it has to be assumed stolen; the cost is reconnecting the app.
 */
export class OAuthStore {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => number = Date.now,
  ) {}

  private timestamp(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString()
  }

  // ---- Clients ---------------------------------------------------------------

  async registerClient(client: NewClient): Promise<RegisteredClient> {
    const clientId = randomUUID()
    const clientSecret = client.authMethod === 'none' ? null : newToken(CLIENT_SECRET_PREFIX)
    const [row] = await this.sql.query<ClientRow>(
      `INSERT INTO oauth_clients
         (client_id, client_name, redirect_uris, token_endpoint_auth_method, secret_hash, created_at)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6)
       RETURNING client_id, client_name, redirect_uris, token_endpoint_auth_method, secret_hash, created_at`,
      [
        clientId,
        client.clientName,
        JSON.stringify(client.redirectUris),
        client.authMethod,
        clientSecret === null ? null : hashToken(clientSecret),
        this.timestamp(),
      ],
    )
    if (!row) throw new Error('INSERT returned no client')
    return { ...toClient(row), clientSecret }
  }

  async findClient(clientId: string): Promise<OAuthClient | null> {
    const row = await this.clientRow(clientId)
    return row ? toClient(row) : null
  }

  /**
   * The client behind the credentials of a token request, or null. A public
   * client has nothing to prove (PKCE does that); a confidential one has to
   * bring the secret it got when it registered.
   */
  async authenticateClient(clientId: string, secret: string | null): Promise<OAuthClient | null> {
    const row = await this.clientRow(clientId)
    if (!row) return null
    if (row.token_endpoint_auth_method === 'none') return toClient(row)
    if (secret === null || row.secret_hash === null) return null
    return sameHash(hashToken(secret), row.secret_hash) ? toClient(row) : null
  }

  private async clientRow(clientId: string): Promise<ClientRow | null> {
    const [row] = await this.sql.query<ClientRow>(
      `SELECT client_id, client_name, redirect_uris, token_endpoint_auth_method, secret_hash, created_at
         FROM oauth_clients
        WHERE client_id = $1`,
      [clientId],
    )
    return row ?? null
  }

  // ---- Codes and tokens -------------------------------------------------------

  /** The code of «Permitir»: bound to the account, the client, its redirect and PKCE. */
  async issueCode(code: NewCode): Promise<string> {
    const value = newToken(CODE_PREFIX)
    await this.sql.query(
      `INSERT INTO oauth_codes
         (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, resource, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        hashToken(value),
        code.clientId,
        code.userId,
        code.redirectUri,
        code.codeChallenge,
        OAUTH_SCOPE,
        code.resource,
        this.timestamp(CODE_TTL_MS),
      ],
    )
    return value
  }

  /**
   * grant_type=authorization_code. The row is locked, so two exchanges of one
   * code at once resolve to one: the second finds it used and revokes.
   */
  async exchangeCode(input: {
    code: string
    clientId: string
    redirectUri: string
    codeVerifier: string
  }): Promise<GrantOutcome> {
    const codeHash = hashToken(input.code)
    const owner = await this.ownerOf('oauth_codes', 'code_hash', codeHash)
    if (!owner) return { ok: false, description: INVALID_CODE }
    return this.sql.transaction(async (tx) => {
      await this.lockAccount(tx, owner, 'FOR SHARE')
      const [row] = await tx.query<CodeRow>(
        `SELECT client_id, user_id, redirect_uri, code_challenge, expires_at, used_at
           FROM oauth_codes
          WHERE code_hash = $1
          FOR UPDATE`,
        [codeHash],
      )
      if (!row) return { ok: false, description: INVALID_CODE }
      if (row.used_at !== null) {
        await this.revokeGrantIn(tx, row.client_id, row.user_id)
        return { ok: false, description: INVALID_CODE }
      }
      if (ms(row.expires_at) <= this.now()) return { ok: false, description: INVALID_CODE }
      if (row.client_id !== input.clientId) return { ok: false, description: INVALID_CODE }
      if (row.redirect_uri !== input.redirectUri) {
        return { ok: false, description: 'La redirect_uri no es la de la autorización.' }
      }
      if (!verifyPkce(input.codeVerifier, row.code_challenge)) {
        return { ok: false, description: 'El code_verifier no corresponde al code_challenge.' }
      }
      await tx.query('UPDATE oauth_codes SET used_at = $2 WHERE code_hash = $1', [
        codeHash,
        this.timestamp(),
      ])
      return { ok: true, tokens: await this.issuePair(tx, row.client_id, row.user_id) }
    })
  }

  /**
   * grant_type=refresh_token. It rotates: the token presented is marked and a
   * new pair comes out. The rotated one is kept until it expires, because
   * seeing it again is how a stolen refresh token shows up.
   */
  async refresh(input: { refreshToken: string; clientId: string }): Promise<GrantOutcome> {
    const tokenHash = hashToken(input.refreshToken)
    const owner = await this.ownerOf(
      'oauth_tokens',
      'token_hash',
      tokenHash,
      "AND kind = 'refresh'",
    )
    if (!owner) return { ok: false, description: INVALID_REFRESH }
    return this.sql.transaction(async (tx) => {
      await this.lockAccount(tx, owner, 'FOR SHARE')
      const [row] = await tx.query<TokenRow>(
        `SELECT token_hash, client_id, user_id, expires_at, revoked_at, rotated_at
           FROM oauth_tokens
          WHERE token_hash = $1 AND kind = 'refresh'
          FOR UPDATE`,
        [tokenHash],
      )
      if (!row) return { ok: false, description: INVALID_REFRESH }
      if (row.rotated_at !== null) {
        await this.revokeGrantIn(tx, row.client_id, row.user_id)
        return { ok: false, description: INVALID_REFRESH }
      }
      if (row.revoked_at !== null || ms(row.expires_at) <= this.now()) {
        return { ok: false, description: INVALID_REFRESH }
      }
      if (row.client_id !== input.clientId) return { ok: false, description: INVALID_REFRESH }
      await tx.query('UPDATE oauth_tokens SET rotated_at = $2 WHERE token_hash = $1', [
        tokenHash,
        this.timestamp(),
      ])
      return { ok: true, tokens: await this.issuePair(tx, row.client_id, row.user_id) }
    })
  }

  /** Who a code or token belongs to, read without locks (see lockAccount). */
  private async ownerOf(
    table: 'oauth_codes' | 'oauth_tokens',
    column: 'code_hash' | 'token_hash',
    hash: string,
    extra = '',
  ): Promise<string | null> {
    const [row] = await this.sql.query<{ user_id: string }>(
      `SELECT user_id FROM ${table} WHERE ${column} = $1 ${extra}`,
      [hash],
    )
    return row?.user_id ?? null
  }

  /**
   * Locks the account's row before any code or token of it. Under READ
   * COMMITTED, locking only the code or the token is not enough: a
   * disconnect (UPDATE … revoked_at) or the password trigger (DELETE) that
   * runs while a refresh inserts its new pair would not see that pair, and it
   * would outlive the revocation. Exchanges and refreshes take the account
   * FOR SHARE (they do not wait for each other); a disconnect takes it FOR
   * UPDATE, and changing the password locks it too, before its trigger runs.
   * So each waits for the other. The order is always users first, then codes
   * or tokens, so they cannot deadlock.
   */
  private async lockAccount(tx: Sql, userId: string, mode: 'FOR SHARE' | 'FOR UPDATE') {
    await tx.query(`SELECT 1 FROM users WHERE id = $1 ${mode}`, [userId])
  }

  private async issuePair(tx: Sql, clientId: string, userId: string): Promise<TokenPair> {
    const access = newToken(ACCESS_TOKEN_PREFIX)
    const refresh = newToken(REFRESH_TOKEN_PREFIX)
    const now = this.timestamp()
    await tx.query(
      `INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, scope, expires_at, created_at)
       VALUES ($1, 'access', $3, $4, $5, $6, $8),
              ($2, 'refresh', $3, $4, $5, $7, $8)`,
      [
        hashToken(access),
        hashToken(refresh),
        clientId,
        userId,
        OAUTH_SCOPE,
        this.timestamp(ACCESS_TOKEN_TTL_MS),
        this.timestamp(REFRESH_TOKEN_TTL_MS),
        now,
      ],
    )
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_MS / 1000,
      refresh_token: refresh,
      scope: OAUTH_SCOPE,
    }
  }

  /** Every token of a client for an account stops working, and its pending codes go. */
  private async revokeGrantIn(tx: Sql, clientId: string, userId: string): Promise<void> {
    await tx.query(
      `UPDATE oauth_tokens SET revoked_at = $3
        WHERE user_id = $1 AND client_id = $2 AND revoked_at IS NULL`,
      [userId, clientId, this.timestamp()],
    )
    await tx.query(
      'DELETE FROM oauth_codes WHERE user_id = $1 AND client_id = $2 AND used_at IS NULL',
      [userId, clientId],
    )
  }

  /**
   * The account an access token opens on /mcp, or null if it does not exist,
   * expired or was revoked. Its use is noted at most once a minute, on it and
   * on the live refresh token of its grant: access tokens last an hour and are
   * cleaned up, the refresh token is what «Apps conectadas» reads.
   */
  async verifyAccessToken(token: string): Promise<SessionUser | null> {
    const tokenHash = hashToken(token)
    const [row] = await this.sql.query<{
      client_id: string
      user_id: string
      email: string
      list_id: string | null
      last_used_at: Date | string | null
    }>(
      `SELECT t.client_id, t.user_id, u.email, l.id AS list_id, t.last_used_at
         FROM oauth_tokens t
         JOIN users u ON u.id = t.user_id
         LEFT JOIN lists l ON l.user_id = u.id
        WHERE t.token_hash = $1
          AND t.kind = 'access'
          AND t.revoked_at IS NULL
          AND t.expires_at > $2`,
      [tokenHash, this.timestamp()],
    )
    if (!row) return null
    const lastUsed = row.last_used_at === null ? null : ms(row.last_used_at)
    if (lastUsed === null || this.now() - lastUsed >= LAST_USED_EVERY_MS) {
      await this.sql.query(
        `UPDATE oauth_tokens SET last_used_at = $4
          WHERE (token_hash = $1)
             OR (user_id = $2 AND client_id = $3 AND kind = 'refresh'
                 AND revoked_at IS NULL AND rotated_at IS NULL)`,
        [tokenHash, row.user_id, row.client_id, this.timestamp()],
      )
    }
    return {
      id: row.user_id,
      email: row.email,
      listId: row.list_id ?? (await new Accounts(this.sql, this.now).listOf(row.user_id)),
    }
  }

  // ---- Connections (Ajustes › Apps conectadas) ---------------------------------

  /**
   * One row per client with a live token for the account, most recently
   * connected first. It counts from the oldest token of the grant still in the
   * database (rotated ones included: they go back to «Permitir»), and its last
   * use is the latest of any of them.
   */
  async connections(userId: string): Promise<ConnectionInfo[]> {
    const rows = await this.sql.query<{
      client_id: string
      client_name: string | null
      connected_at: Date | string
      last_used_at: Date | string | null
    }>(
      `SELECT t.client_id, c.client_name,
              min(t.created_at) AS connected_at,
              max(t.last_used_at) AS last_used_at
         FROM oauth_tokens t
         JOIN oauth_clients c ON c.client_id = t.client_id
        WHERE t.user_id = $1 AND t.revoked_at IS NULL AND t.expires_at > $2
        GROUP BY t.client_id, c.client_name
       HAVING bool_or(t.rotated_at IS NULL)
        ORDER BY connected_at DESC, t.client_id`,
      [userId, this.timestamp()],
    )
    return rows.map((row) => ({
      clientId: row.client_id,
      clientName: row.client_name ?? UNNAMED_CLIENT,
      connectedAt: iso(row.connected_at),
      lastUsedAt: row.last_used_at === null ? null : iso(row.last_used_at),
    }))
  }

  /** «Desconectar»: revokes the client for the account. false if it was not connected. */
  async disconnect(userId: string, clientId: string): Promise<boolean> {
    return this.sql.transaction(async (tx) => {
      // Users first, as in exchangeCode and refresh (see lockAccount).
      await this.lockAccount(tx, userId, 'FOR UPDATE')
      const [live] = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM oauth_tokens
          WHERE user_id = $1 AND client_id = $2
            AND revoked_at IS NULL AND rotated_at IS NULL AND expires_at > $3`,
        [userId, clientId, this.timestamp()],
      )
      if (Number(live?.n ?? 0) === 0) return false
      await this.revokeGrantIn(tx, clientId, userId)
      return true
    })
  }

  // ---- Housekeeping -------------------------------------------------------------

  /**
   * Codes a day past their expiry. Not before: a used code that comes back
   * still has to revoke its grant for a while. Returns how many went.
   */
  async deleteExpiredCodes(): Promise<number> {
    const rows = await this.sql.query<{ code_hash: string }>(
      'DELETE FROM oauth_codes WHERE expires_at < $1 RETURNING code_hash',
      [this.timestamp(-CODE_KEPT_AFTER_EXPIRY_MS)],
    )
    return rows.length
  }

  /** Expired tokens (revoked and rotated ones included). Returns how many went. */
  async deleteExpiredTokens(): Promise<number> {
    const rows = await this.sql.query<{ token_hash: string }>(
      'DELETE FROM oauth_tokens WHERE expires_at <= $1 RETURNING token_hash',
      [this.timestamp()],
    )
    return rows.length
  }
}
