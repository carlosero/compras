export interface DevAccount {
  email: string
  password: string
}

export interface ServerConfig {
  production: boolean
  port: number
  /** Postgres connection string (DATABASE_URL), or null when it is missing. */
  databaseUrl: string | null
  /** Anyone can create an account unless COMPRAS_SIGNUP is «closed». */
  signupOpen: boolean
  /** Outside production, an account created at startup (COMPRAS_DEV_EMAIL/PASSWORD). */
  devAccount: DevAccount | null
  /** Built client (`dist/client`) to serve, or null to serve only the API. */
  clientDir: string | null
}

export function loadConfig(env: NodeJS.ProcessEnv, clientDir: string | null): ServerConfig {
  const port = Number.parseInt(env.PORT ?? '', 10)
  const production = env.NODE_ENV === 'production'
  const devEmail = env.COMPRAS_DEV_EMAIL?.trim()
  const devPassword = env.COMPRAS_DEV_PASSWORD
  return {
    production,
    port: Number.isInteger(port) && port > 0 ? port : 3000,
    databaseUrl: env.DATABASE_URL?.trim() || null,
    signupOpen: env.COMPRAS_SIGNUP?.trim().toLowerCase() !== 'closed',
    devAccount:
      !production && devEmail && devPassword ? { email: devEmail, password: devPassword } : null,
    clientDir,
  }
}

/** What to do when DATABASE_URL is missing (never prints a connection string). */
export function missingDatabaseMessage(production: boolean): string {
  return production
    ? 'Falta DATABASE_URL: en Coolify, copia la «Postgres URL (internal)» de compras-db en las variables de la app compras (como secreta) y vuelve a desplegar.'
    : 'Falta DATABASE_URL: copia .env.example a .env y levanta Postgres con «docker compose up -d --wait db».'
}
