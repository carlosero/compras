import { defineConfig, devices } from '@playwright/test'
import { E2E_PORT } from './tests/e2e/constants'

// Every run builds the app and starts the production server. With
// E2E_BASE_URL (for example a local Docker container) no server is started.
const externalBaseUrl = process.env.E2E_BASE_URL

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: externalBaseUrl ?? `http://localhost:${E2E_PORT}`,
    locale: 'es-ES',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: externalBaseUrl
    ? undefined
    : {
        command: 'npm run build && node dist/server/index.js',
        url: `http://localhost:${E2E_PORT}/api/health`,
        reuseExistingServer: false,
        timeout: 180_000,
        stdout: 'pipe',
        env: {
          NODE_ENV: 'production',
          PORT: String(E2E_PORT),
        },
      },
})
