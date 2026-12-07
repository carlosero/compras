import { type Context, Hono } from 'hono'
import { cors } from 'hono/cors'
import type { ApiErrorBody } from '../../shared/api'
import {
  type AuthorizeDecisionResponse,
  OAUTH_SCOPE,
  type OAuthClientResponse,
  UNNAMED_CLIENT,
} from '../../shared/oauth'
import { z } from '../../shared/zod'
import type { OAuthStore } from '../domain/oauth'
import type { RateLimiter } from '../limits'
import {
  type AuthorizeValidation,
  clientRedirect,
  errorPage,
  validateAuthorizeRequest,
} from '../oauth/authorize'
import { GRANT_TYPES, validateRegistration } from '../oauth/clients'
import { answerTokenRequest } from '../oauth/grants'
import { metadataRoutes } from '../oauth/metadata'
import { type AppEnv, clientIp, sessionUser } from './auth'
import { readBody } from './request'

export interface OAuthDeps {
  oauth: OAuthStore
  /** The issuer (APP_URL). */
  appUrl: string
  /** Registrations from one IP: 10 an hour. */
  registerByIp: RateLimiter
  now: () => number
}

/** No proxy or browser keeps a credential (RFC 6749 §5.1). */
function noStore(c: Context): void {
  c.header('Cache-Control', 'no-store')
  c.header('Pragma', 'no-cache')
}

/**
 * What the OAuth clients call, outside /api: discovery, registration,
 * authorization and tokens. No cookies here (PKCE and client credentials
 * instead), so the CSRF guard of /api does not apply and CORS is open for the
 * clients that live in a browser.
 */
export function oauthRoutes(deps: OAuthDeps): Hono {
  const app = new Hono()

  app.route('/', metadataRoutes(deps.appUrl))

  app.use(
    '/oauth/register',
    cors({
      origin: '*',
      allowMethods: ['POST', 'OPTIONS'],
      allowHeaders: ['content-type'],
      maxAge: 86400,
    }),
  )
  app.use(
    '/oauth/token',
    cors({
      origin: '*',
      allowMethods: ['POST', 'OPTIONS'],
      allowHeaders: ['content-type', 'authorization'],
      maxAge: 86400,
    }),
  )

  app.post('/oauth/register', async (c) => {
    noStore(c)
    const ip = clientIp(c)
    const decision = deps.registerByIp.check(ip, deps.now())
    if (!decision.allowed) {
      c.header('Retry-After', String(decision.retryAfterSeconds))
      return c.json(
        {
          error: 'too_many_requests',
          error_description: 'Demasiados registros desde esta dirección. Espera un rato.',
        },
        429,
      )
    }
    const body: unknown = await c.req.json().catch(() => undefined)
    const checked = validateRegistration(body)
    if (!checked.ok) return c.json(checked.error, 400)

    const client = await deps.oauth.registerClient(checked.client)
    deps.registerByIp.hit(ip, deps.now())
    return c.json(
      {
        client_id: client.clientId,
        client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
        ...(client.clientSecret === null
          ? {}
          : { client_secret: client.clientSecret, client_secret_expires_at: 0 }),
        ...(client.clientName === null ? {} : { client_name: client.clientName }),
        redirect_uris: client.redirectUris,
        grant_types: [...GRANT_TYPES],
        response_types: ['code'],
        token_endpoint_auth_method: client.authMethod,
        scope: OAUTH_SCOPE,
      },
      201,
    )
  })

  app.get('/oauth/authorize', async (c) => {
    noStore(c)
    const url = new URL(c.req.url)
    const result = await validateAuthorizeRequest(url.searchParams, deps)
    if (result.kind === 'page') return c.html(errorPage(result.message), 400)
    if (result.kind === 'redirect') return c.redirect(errorRedirect(result, deps.appUrl), 302)
    // The screen of «Permitir» takes the same query and sends it back.
    return c.redirect(`/conectar${url.search}`, 302)
  })

  app.post('/oauth/token', async (c) => {
    noStore(c)
    const answer = await answerTokenRequest({
      contentType: c.req.header('content-type'),
      authorization: c.req.header('authorization'),
      body: await c.req.text(),
      oauth: deps.oauth,
      appUrl: deps.appUrl,
    })
    if (answer.status === 401 && answer.basic) {
      c.header('WWW-Authenticate', 'Basic realm="compras"')
    }
    return c.json(answer.body, answer.status)
  })

  return app
}

function errorRedirect(
  result: Extract<AuthorizeValidation, { kind: 'redirect' }>,
  issuer: string,
): string {
  return clientRedirect(
    result.redirectUri,
    { error: result.error, error_description: result.description },
    result.state,
    issuer,
  )
}

const MAX_QUERY_LENGTH = 8 * 1024

const decisionSchema = z.object({
  approve: z.boolean('Falta la decisión: permitir o cancelar.'),
  query: z
    .string('Falta la petición de la app.')
    .max(MAX_QUERY_LENGTH, 'La petición de la app es demasiado larga.'),
})

/** What /conectar asks, under /api: it needs the session (and the CSRF guard). */
export function oauthApiRoutes(deps: OAuthDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  // Who asks and where the code goes. Registration is open, so anyone can
  // call their client «Claude»: the screen shows the host as well.
  app.get('/oauth/client', async (c) => {
    const clientId = c.req.query('client_id')
    const client = clientId ? await deps.oauth.findClient(clientId) : null
    if (!client) {
      return c.json<ApiErrorBody>(
        { error: 'Esta app no está registrada en Compras.', code: 'not_found' },
        404,
      )
    }
    const redirectUri = c.req.query('redirect_uri')
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      return c.json<ApiErrorBody>(
        {
          error:
            'La dirección de vuelta (redirect_uri) no es ninguna de las que registró esta app.',
          code: 'bad_request',
        },
        400,
      )
    }
    return c.json<OAuthClientResponse>({
      clientName: client.clientName ?? UNNAMED_CLIENT,
      redirectHost: new URL(redirectUri).host,
    })
  })

  // «Permitir» or «Cancelar». Everything is checked again: the query came
  // through the browser.
  app.post('/oauth/authorize', async (c) => {
    const body = await readBody(c, decisionSchema)
    if (!body.ok) return body.response
    const query = body.data.query.startsWith('?') ? body.data.query.slice(1) : body.data.query
    const result = await validateAuthorizeRequest(new URLSearchParams(query), deps)
    if (result.kind === 'page') {
      return c.json<ApiErrorBody>({ error: result.message, code: 'bad_request' }, 400)
    }
    if (result.kind === 'redirect') {
      return c.json<AuthorizeDecisionResponse>({ redirectTo: errorRedirect(result, deps.appUrl) })
    }
    const { request } = result
    if (!body.data.approve) {
      return c.json<AuthorizeDecisionResponse>({
        redirectTo: clientRedirect(
          request.redirectUri,
          { error: 'access_denied', error_description: 'La persona no dio acceso.' },
          request.state,
          deps.appUrl,
        ),
      })
    }
    const code = await deps.oauth.issueCode({
      clientId: request.client.clientId,
      userId: sessionUser(c).id,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      resource: request.resource,
    })
    return c.json<AuthorizeDecisionResponse>({
      redirectTo: clientRedirect(request.redirectUri, { code }, request.state, deps.appUrl),
    })
  })

  return app
}
