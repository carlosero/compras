import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { checkEmail, checkNewPassword } from '../shared/account'
import { APP_VERSION } from '../shared/version'
import { createApp } from './app'
import { hashPassword } from './auth'
import { loadConfig, missingDatabaseMessage } from './config'
import { Accounts } from './domain/accounts'
import { OAuthStore } from './domain/oauth'
import { describeError } from './errors'
import { type CleanupTask, scheduleCleanup } from './maintenance'
import { migrate } from './migrations'
import { connect } from './sql'

// In the build, this file is dist/server/index.js and the client is dist/client.
// From source (npm run dev) there is no built client: Vite serves it.
const builtClient = fileURLToPath(new URL('../client', import.meta.url))
const clientDir = existsSync(`${builtClient}/index.html`) ? builtClient : null

const config = loadConfig(process.env, clientDir)

if (!config.databaseUrl) {
  console.error(missingDatabaseMessage(config.production))
  process.exit(1)
}

const sql = connect(config.databaseUrl)
try {
  const applied = await migrate(sql)
  if (applied > 0) {
    console.log(
      `Base de datos al día: ${applied === 1 ? '1 migración aplicada' : `${applied} migraciones aplicadas`}.`,
    )
  }
} catch (error) {
  console.error('No se pudo preparar la base de datos:', describeError(error))
  await sql.close().catch(() => {})
  process.exit(1)
}

const accounts = new Accounts(sql)
const oauth = new OAuthStore(sql)

// Development only: the account of .env.example, so there is always a way in.
if (config.devAccount) {
  const email = checkEmail(config.devAccount.email)
  const password = checkNewPassword(config.devAccount.password)
  if (email.ok && password.ok) {
    const created = await accounts.ensureUser(email.value, await hashPassword(password.value))
    console.log(`Cuenta de desarrollo: ${email.value}${created ? ' (creada ahora)' : ''}`)
  } else {
    console.warn(
      'COMPRAS_DEV_EMAIL o COMPRAS_DEV_PASSWORD no son válidos: no hay cuenta de desarrollo.',
    )
  }
}

if (!config.signupOpen) console.log('El registro de cuentas nuevas está cerrado (COMPRAS_SIGNUP).')
if (config.production && !config.appUrlSet) {
  console.warn(
    `Falta APP_URL (la dirección pública de la app): el MCP solo atiende en ${config.appUrl} y Claude no puede conectarse.`,
  )
}

// Expired rows are useless: they go now and once a day.
const cleanupTasks: CleanupTask[] = [
  { name: 'las sesiones caducadas', run: () => accounts.deleteExpiredSessions() },
  { name: 'los códigos de OAuth vencidos', run: () => oauth.deleteExpiredCodes() },
  { name: 'los tokens de OAuth caducados', run: () => oauth.deleteExpiredTokens() },
]
const stopCleanup = scheduleCleanup(cleanupTasks)

const app = createApp({ config, sql })

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(
    `compras ${APP_VERSION} escuchando en el puerto ${info.port}` +
      (config.production ? ' (producción)' : ' (desarrollo)') +
      (clientDir ? '' : ' · solo API'),
  )
})

function shutdown(): void {
  stopCleanup()
  server.close(() => {
    sql.close().finally(() => process.exit(0))
  })
  setTimeout(() => process.exit(0), 5_000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
