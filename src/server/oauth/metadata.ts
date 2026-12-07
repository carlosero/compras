import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { OAUTH_SCOPE } from '../../shared/oauth'
import { AUTH_METHODS, GRANT_TYPES } from './clients'
import { mcpResource } from './tokens'

// Discovery. The 401 of /mcp points at the protected resource metadata (RFC
// 9728), which names this server as its authorization server; its own metadata
// (RFC 8414) lists the endpoints. Clients also try the variants with a path,
// so those answer the same. No session and no cookies: CORS is open.

/** RFC 9728. */
export function protectedResourceMetadata(appUrl: string) {
  return {
    resource: mcpResource(appUrl),
    authorization_servers: [appUrl],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Compras',
  }
}

/** RFC 8414. */
export function authorizationServerMetadata(appUrl: string) {
  return {
    issuer: appUrl,
    authorization_endpoint: `${appUrl}/oauth/authorize`,
    token_endpoint: `${appUrl}/oauth/token`,
    registration_endpoint: `${appUrl}/oauth/register`,
    scopes_supported: [OAUTH_SCOPE],
    response_types_supported: ['code'],
    grant_types_supported: [...GRANT_TYPES],
    // S256 only: OAuth 2.1 forbids plain.
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: [...AUTH_METHODS],
    // RFC 9207: every answer to the client carries `iss`.
    authorization_response_iss_parameter_supported: true,
  }
}

export function metadataRoutes(appUrl: string): Hono {
  const app = new Hono()
  const resource = protectedResourceMetadata(appUrl)
  const server = authorizationServerMetadata(appUrl)

  app.use(
    '/.well-known/*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'OPTIONS'],
      allowHeaders: ['mcp-protocol-version'],
      maxAge: 86400,
    }),
  )

  for (const path of [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
  ]) {
    app.get(path, (c) => c.json(resource))
  }
  for (const path of [
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-authorization-server/*',
  ]) {
    app.get(path, (c) => c.json(server))
  }

  return app
}
