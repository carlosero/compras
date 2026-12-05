import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { APP_VERSION } from '../shared/version'
import { createApp } from './app'
import { loadConfig } from './config'

// In the build, this file is dist/server/index.js and the client is dist/client.
// From source (npm run dev) there is no built client: Vite serves it.
const builtClient = fileURLToPath(new URL('../client', import.meta.url))
const clientDir = existsSync(`${builtClient}/index.html`) ? builtClient : null

const config = loadConfig(process.env, clientDir)
const app = createApp({ config })

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(
    `compras ${APP_VERSION} escuchando en el puerto ${info.port}` +
      (config.production ? ' (producción)' : ' (desarrollo)') +
      (clientDir ? '' : ' · solo API'),
  )
})

function shutdown(): void {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 5_000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
