import { Hono } from 'hono'
import type { ApiErrorBody } from '../../shared/api'
import type { ConnectionsResponse } from '../../shared/oauth'
import type { OAuthStore } from '../domain/oauth'
import { type AppEnv, sessionUser } from './auth'
import { isUuid } from './request'

/** The apps connected by OAuth to the session's account (Ajustes › Apps conectadas). */
export function connectionRoutes(oauth: OAuthStore): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/connections', async (c) =>
    c.json<ConnectionsResponse>({ connections: await oauth.connections(sessionUser(c).id) }),
  )

  // «Desconectar». Client ids are uuids: anything else was never connected.
  app.delete('/connections/:clientId', async (c) => {
    const clientId = c.req.param('clientId')
    if (!isUuid(clientId) || !(await oauth.disconnect(sessionUser(c).id, clientId))) {
      return c.json<ApiErrorBody>(
        { error: 'Esa app ya no está conectada.', code: 'not_found' },
        404,
      )
    }
    return c.body(null, 204)
  })

  return app
}
