import { Hono } from 'hono'
import type { ApiErrorBody, HealthInfo } from '../shared/api'
import { APP_VERSION } from '../shared/version'
import type { ServerConfig } from './config'
import { mountClient } from './static'

export interface AppDeps {
  config: ServerConfig
}

export function createApp(deps: AppDeps): Hono {
  const { config } = deps
  const app = new Hono()

  app.onError((err, c) => {
    console.error('Error inesperado al atender', c.req.method, c.req.path, err)
    return c.json<ApiErrorBody>(
      { error: 'Algo salió mal en el servidor.', code: 'server_error' },
      500,
    )
  })

  app.use('/api/*', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
  })

  app.get('/api/health', (c) => c.json<HealthInfo>({ ok: true, version: APP_VERSION }))

  app.all('/api/*', (c) =>
    c.json<ApiErrorBody>({ error: 'No encontrado.', code: 'not_found' }, 404),
  )

  if (config.clientDir) mountClient(app, config.clientDir)

  return app
}
