import { Hono } from 'hono'
import type { ApiErrorBody, HealthInfo } from '../shared/api'
import { APP_VERSION } from '../shared/version'
import type { ServerConfig } from './config'
import { describeError } from './errors'
import { httpsOnly } from './https'
import { ROBOTS_TXT, securityHeaders } from './security'
import { ping, type Sql } from './sql'
import { mountClient } from './static'

export interface AppDeps {
  config: ServerConfig
  sql: Sql
}

export function createApp(deps: AppDeps): Hono {
  const { config, sql } = deps
  const app = new Hono()

  app.onError((err, c) => {
    console.error('Error inesperado al atender', c.req.method, c.req.path, err)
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

  app.all('/api/*', (c) =>
    c.json<ApiErrorBody>({ error: 'No encontrado.', code: 'not_found' }, 404),
  )

  if (config.clientDir) mountClient(app, config.clientDir)

  return app
}
