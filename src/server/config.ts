export interface ServerConfig {
  production: boolean
  port: number
  /** Postgres connection string (DATABASE_URL), or null when it is missing. */
  databaseUrl: string | null
  /** Built client (`dist/client`) to serve, or null to serve only the API. */
  clientDir: string | null
}

export function loadConfig(env: NodeJS.ProcessEnv, clientDir: string | null): ServerConfig {
  const port = Number.parseInt(env.PORT ?? '', 10)
  return {
    production: env.NODE_ENV === 'production',
    port: Number.isInteger(port) && port > 0 ? port : 3000,
    databaseUrl: env.DATABASE_URL?.trim() || null,
    clientDir,
  }
}

/** What to do when DATABASE_URL is missing (never prints a connection string). */
export function missingDatabaseMessage(production: boolean): string {
  return production
    ? 'Falta DATABASE_URL: en Coolify, copia la «Postgres URL (internal)» de compras-db en las variables de la app compras (como secreta) y vuelve a desplegar.'
    : 'Falta DATABASE_URL: copia .env.example a .env y levanta Postgres con «docker compose up -d --wait db».'
}
