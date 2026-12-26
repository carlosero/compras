import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { ApiErrorBody, HealthInfo } from '../shared/api'
import { APP_VERSION } from '../shared/version'
import { BCRYPT_COST } from './auth'
import type { ServerConfig } from './config'
import { Accounts } from './domain/accounts'
import { History } from './domain/history'
import { Lists } from './domain/list'
import { OAuthStore } from './domain/oauth'
import { Products } from './domain/products'
import { PersonalTokens } from './domain/tokens'
import { describeError } from './errors'
import { httpsOnly } from './https'
import { type AuthLimiters, defaultAuthLimiters } from './limits'
import { mcpRoutes } from './mcp/http'
import { MCP_RATE_LIMIT, TokenBuckets } from './mcp/rateLimit'
import { type AppEnv, type AuthDeps, authRoutes, loadSession, requireSession } from './routes/auth'
import { connectionRoutes } from './routes/connections'
import { historyRoutes } from './routes/history'
import { listRoutes } from './routes/list'
import { type OAuthDeps, oauthApiRoutes, oauthRoutes } from './routes/oauth'
import { productRoutes } from './routes/products'
import { rememberTimeZone } from './routes/timeZone'
import { tokenRoutes } from './routes/tokens'
import { csrfGuard, ROBOTS_TXT, securityHeaders } from './security'
import { ping, type Sql } from './sql'
import { mountClient } from './static'

export interface AppDeps {
  config: ServerConfig
  sql: Sql
  limiters?: AuthLimiters
  /** The limit of /mcp per account. */
  mcpLimiter?: TokenBuckets
  now?: () => number
  /** bcrypt cost; the tests lower it to stay fast. */
  bcryptCost?: number
}

export const MAX_BODY_BYTES = 256 * 1024

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const { config, sql } = deps
  const now = deps.now ?? Date.now
  const accounts = new Accounts(sql, now)
  const lists = new Lists(sql, now)
  const history = new History(sql, now)
  const products = new Products(sql)
  const tokens = new PersonalTokens(sql, now)
  const oauth = new OAuthStore(sql, now)
  const authDeps: AuthDeps = {
    accounts,
    limiters: deps.limiters ?? defaultAuthLimiters(),
    signupOpen: config.signupOpen,
    secureCookies: config.production,
    bcryptCost: deps.bcryptCost ?? BCRYPT_COST,
    now,
  }
  const oauthDeps: OAuthDeps = {
    oauth,
    appUrl: config.appUrl,
    registerByIp: authDeps.limiters.oauthRegisterByIp,
    now,
  }

  const app = new Hono<AppEnv>()

  app.onError((err, c) => {
    console.error('Error inesperado al atender', c.req.method, c.req.path, describeError(err))
    return c.json<ApiErrorBody>(
      { error: 'Algo salió mal en el servidor.', code: 'server_error' },
      500,
    )
  })

  app.use('*', httpsOnly())
  app.use('*', securityHeaders())

  app.use('/api/*', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
  })
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        c.json<ApiErrorBody>(
          { error: 'El contenido es demasiado grande.', code: 'too_large' },
          413,
        ),
    }),
  )
  app.use('/api/*', csrfGuard())
  app.use(
    '/oauth/*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        c.json(
          { error: 'invalid_request', error_description: 'El contenido es demasiado grande.' },
          413,
        ),
    }),
  )

  app.get('/robots.txt', (c) => c.text(ROBOTS_TXT))

  // Healthy only when Postgres answers: during a deployment that cannot reach
  // the database, Coolify keeps the previous container.
  let databaseUp = true
  app.get('/api/health', async (c) => {
    const ok = await ping(sql).then(
      () => true,
      (error: unknown) => {
        if (databaseUp) console.error('La base de datos no responde:', describeError(error))
        return false
      },
    )
    if (ok && !databaseUp) console.log('La base de datos vuelve a responder.')
    databaseUp = ok
    return c.json<HealthInfo>({ ok, version: APP_VERSION }, ok ? 200 : 503)
  })

  // From here on, the session cookie (if any) is read once per request.
  app.use('/api/*', loadSession(authDeps))
  app.route('/api/auth', authRoutes(authDeps))

  // Everything else under /api needs a session.
  app.use('/api/*', requireSession())
  app.use('/api/*', rememberTimeZone(lists))
  app.route('/api', listRoutes(lists))
  app.route('/api', productRoutes(products))
  app.route('/api', historyRoutes(history))
  app.route('/api', tokenRoutes(tokens))
  app.route('/api', connectionRoutes(oauth))
  app.route('/api', oauthApiRoutes(oauthDeps))

  app.all('/api/*', (c) =>
    c.json<ApiErrorBody>({ error: 'No encontrado.', code: 'not_found' }, 404),
  )

  // The MCP for Claude: credentials in a header, never the session cookie.
  app.route(
    '/',
    mcpRoutes({
      appUrl: config.appUrl,
      lists,
      history,
      tokens,
      oauth,
      limiter: deps.mcpLimiter ?? new TokenBuckets(MCP_RATE_LIMIT),
      failedByIp: authDeps.limiters.mcpFailedByIp,
      now,
      maxBodyBytes: MAX_BODY_BYTES,
    }),
  )

  // OAuth 2.1 for connecting Claude: discovery, registration, authorize, token.
  app.route('/', oauthRoutes(oauthDeps))

  if (config.clientDir) mountClient(app, config.clientDir)

  return app
}
