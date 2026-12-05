// Test-only values for the local production build started by Playwright.
export const E2E_PORT = 3100

// The Postgres of compose.yaml. Each run recreates the E2E_DATABASE database in it.
export const E2E_ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ?? 'postgres://compras:compras@localhost:5434/compras'
export const E2E_DATABASE = 'compras_e2e'

export function e2eDatabaseUrl(): string {
  const url = new URL(E2E_ADMIN_DATABASE_URL)
  url.pathname = `/${E2E_DATABASE}`
  return url.toString()
}

// Test accounts only ever use @compras.test addresses.
export const E2E_EMAIL = 'prueba@compras.test'
export const E2E_PASSWORD = 'clave-de-prueba-e2e'
