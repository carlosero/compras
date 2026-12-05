import { expect, type Page } from '@playwright/test'
import { E2E_EMAIL, E2E_PASSWORD } from './constants'

/**
 * Makes sure a test account exists, leaving the page logged out. It tries to
 * log in first: the server allows only 3 new accounts per IP and hour, and
 * once that is spent it answers 429 even for an email that already exists.
 */
export async function ensureAccount(page: Page, email = E2E_EMAIL): Promise<void> {
  const headers = { origin: new URL(page.url()).origin }
  const data = { email, password: E2E_PASSWORD }
  const login = await page.request.post('/api/auth/login', { data, headers })
  if (login.status() !== 200) {
    expect(login.status()).toBe(401)
    const register = await page.request.post('/api/auth/register', { data, headers })
    expect(register.status()).toBe(201)
  }
  await page.request.post('/api/auth/logout', { headers })
}

/** The page shows the list of the account `email`. */
export async function expectSignedIn(page: Page, email: string): Promise<void> {
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByText(email)).toBeVisible()
}

/** Logs in through «Entrar» with a test account (created if needed). */
export async function login(page: Page, email = E2E_EMAIL): Promise<void> {
  await page.goto('/entrar')
  await ensureAccount(page, email)
  await page.getByLabel('Correo').fill(email)
  await page.getByLabel('Contraseña').fill(E2E_PASSWORD)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expectSignedIn(page, email)
}
