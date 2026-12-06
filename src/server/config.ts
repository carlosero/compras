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
  /**
   * The public address (APP_URL), as an origin: the address of the MCP and the
   * OAuth issuer. Without a valid one, http://localhost and the port.
   */
  appUrl: string
  /** Whether APP_URL gave it (in production it has to). */
  appUrlSet: boolean
}

/** The origin of an http(s) address, or null if it is not one. */
function publicOrigin(value: string | undefined): string | null {
  const text = value?.trim()
  if (!text) return null
  try {
    const url = new URL(text)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null
  } catch {
    return null
  }
}

export function loadConfig(env: NodeJS.ProcessEnv, clientDir: string | null): ServerConfig {
  const port = Number.parseInt(env.PORT ?? '', 10)
  const production = env.NODE_ENV === 'production'
  const devEmail = env.COMPRAS_DEV_EMAIL?.trim()
  const devPassword = env.COMPRAS_DEV_PASSWORD
  const httpPort = Number.isInteger(port) && port > 0 ? port : 3000
  const appUrl = publicOrigin(env.APP_URL)
  return {
    production,
    port: httpPort,
    databaseUrl: env.DATABASE_URL?.trim() || null,
    signupOpen: env.COMPRAS_SIGNUP?.trim().toLowerCase() !== 'closed',
    devAccount:
      !production && devEmail && devPassword ? { email: devEmail, password: devPassword } : null,
    clientDir,
    appUrl: appUrl ?? `http://localhost:${httpPort}`,
    appUrlSet: appUrl !== null,
  }
}

/** What to do when DATABASE_URL is missing (never prints a connection string). */
export function missingDatabaseMessage(production: boolean): string {
  return production
    ? 'Falta DATABASE_URL: en Coolify, copia la «Postgres URL (internal)» de compras-db en las variables de la app compras (como secreta) y vuelve a desplegar.'
    : 'Falta DATABASE_URL: copia .env.example a .env y levanta Postgres con «docker compose up -d --wait db».'
}
