import {
  type AuthInfo,
  createMcpHandler,
  hostHeaderValidationResponse,
} from '@modelcontextprotocol/server'
import { type Context, Hono } from 'hono'
import type { ApiErrorBody } from '../../shared/api'
import type { SessionUser } from '../domain/accounts'
import type { History } from '../domain/history'
import type { Lists } from '../domain/list'
import type { OAuthStore } from '../domain/oauth'
import type { PersonalTokens } from '../domain/tokens'
import { describeError } from '../errors'
import type { RateLimiter } from '../limits'
import { clientIp } from '../routes/auth'
import { presentedCredential, resolveCredential } from './credentials'
import type { TokenBuckets } from './rateLimit'
import { createMcpServer } from './server'

export interface McpDeps {
  /** The public address (APP_URL): its host is the one /mcp answers, with localhost. */
  appUrl: string
  lists: Lists
  history: History
  tokens: PersonalTokens
  oauth: OAuthStore
  limiter: TokenBuckets
  /** Refused credentials per IP: past the limit, a refused one gets 429 instead of 401. */
  failedByIp: RateLimiter
  now: () => number
  /** Largest body read, in bytes. */
  maxBodyBytes: number
}

/** Where the account travels from the credential check to the tools. */
const ACCOUNT = 'compras.account'

function tooManyRequests(c: Context, retryAfterSeconds: number, error: string) {
  c.header('Retry-After', String(retryAfterSeconds))
  return c.json<ApiErrorBody>({ error, code: 'too_many_requests', retryAfterSeconds }, 429)
}

/** What the SDK reports when it turns down a subscriptions/listen (see maxSubscriptions). */
function isRefusedListen(error: Error): boolean {
  return error.message.startsWith('subscriptions/listen refused')
}

function accountOf(authInfo: AuthInfo | undefined): SessionUser {
  const user = authInfo?.extra?.[ACCOUNT] as SessionUser | undefined
  if (!user) throw new Error('An MCP request reached the tools without an account')
  return user
}

/**
 * POST /mcp: Streamable HTTP without state. Each request checks the host, the
 * credential and the limit of its account, and only then gets a server of its
 * own with the tools of that account.
 */
export function mcpRoutes(deps: McpDeps): Hono {
  const app = new Hono()
  // DNS rebinding: a page cannot reach this server through a name of its own.
  const allowedHosts = [...new Set([new URL(deps.appUrl).hostname, 'localhost'])]
  // Without this in the 401, Claude does not find the OAuth.
  const resourceMetadata = `${deps.appUrl}/.well-known/oauth-protected-resource`

  const handler = createMcpHandler(
    ({ authInfo }) =>
      createMcpServer(accountOf(authInfo), {
        lists: deps.lists,
        history: deps.history,
        now: deps.now,
      }),
    {
      maxRequestBodySize: deps.maxBodyBytes,
      // Nothing is ever published here (the tools never change, and the
      // server says so in its capabilities), so a subscriptions/listen stream
      // would only stay open, idle: every one is turned down.
      maxSubscriptions: 0,
      onerror: (error) => {
        if (isRefusedListen(error)) return
        console.error('Error en el MCP:', describeError(error))
      },
    },
  )

  app.use('/mcp', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
  })

  app.all('/mcp', async (c) => {
    const rejected = hostHeaderValidationResponse(c.req.raw, allowedHosts)
    if (rejected) return rejected

    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST')
      return c.json<ApiErrorBody>(
        { error: 'El MCP solo atiende POST.', code: 'method_not_allowed' },
        405,
      )
    }

    const credential = presentedCredential(c.req.raw.headers)
    let user: SessionUser | null = null
    if (credential) {
      // A valid credential always gets in, even from a blocked IP: Claude's
      // apps share their way out, and one blocked IP would lock out everyone
      // behind it. Only refused credentials count, and only they are refused.
      user = await resolveCredential(credential, deps)
      if (!user) {
        const ip = clientIp(c)
        const blocked = deps.failedByIp.check(ip, deps.now())
        if (!blocked.allowed) {
          return tooManyRequests(
            c,
            blocked.retryAfterSeconds,
            'Demasiados intentos con credenciales que no valen. Espera unos minutos.',
          )
        }
        deps.failedByIp.hit(ip, deps.now())
      }
    }
    if (!user) {
      c.header(
        'WWW-Authenticate',
        credential
          ? `Bearer error="invalid_token", resource_metadata="${resourceMetadata}"`
          : `Bearer resource_metadata="${resourceMetadata}"`,
      )
      return c.json<ApiErrorBody>(
        {
          error:
            'Falta un token válido: crea uno en Ajustes › Tokens personales, o conecta Claude como conector.',
          code: 'unauthorized',
        },
        401,
      )
    }

    const decision = deps.limiter.take(user.id, deps.now())
    if (!decision.allowed) {
      return tooManyRequests(
        c,
        decision.retryAfterSeconds,
        'Demasiadas peticiones seguidas. Espera un momento.',
      )
    }

    const authInfo: AuthInfo = {
      token: 'verified',
      clientId: user.id,
      scopes: ['mcp'],
      extra: { [ACCOUNT]: user },
    }
    return handler.fetch(c.req.raw, { authInfo })
  })

  return app
}
