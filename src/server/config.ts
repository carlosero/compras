export interface ServerConfig {
  production: boolean
  port: number
  /** Built client (`dist/client`) to serve, or null to serve only the API. */
  clientDir: string | null
}

export function loadConfig(env: NodeJS.ProcessEnv, clientDir: string | null): ServerConfig {
  const port = Number.parseInt(env.PORT ?? '', 10)
  return {
    production: env.NODE_ENV === 'production',
    port: Number.isInteger(port) && port > 0 ? port : 3000,
    clientDir,
  }
}
