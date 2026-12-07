// Drops and recreates the end-to-end database, so every run starts empty.
// Run by Playwright's webServer command before the production build starts,
// and by `npm run e2e:reset` before a run against a Docker container.
import pg from 'pg'
import { E2E_ADMIN_DATABASE_URL, E2E_DATABASE } from './constants'

const client = new pg.Client({ connectionString: E2E_ADMIN_DATABASE_URL })
try {
  await client.connect()
} catch (error) {
  console.error(
    `No hay Postgres para las pruebas (${(error as Error).message}). Levántalo con: docker compose up -d --wait db`,
  )
  process.exit(1)
}
await client.query(`DROP DATABASE IF EXISTS ${E2E_DATABASE} WITH (FORCE)`)
await client.query(`CREATE DATABASE ${E2E_DATABASE}`)
await client.end()
