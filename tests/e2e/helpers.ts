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
  // JSON, as the CSRF guard asks of anything that changes data.
  const logout = await page.request.post('/api/auth/logout', { data: {}, headers })
  expect(logout.ok()).toBe(true)
}

/** The page shows the list, and the session is the one of `email`. */
export async function expectSignedIn(page: Page, email: string): Promise<void> {
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByLabel('Añadir a la lista')).toBeVisible()
  const session = await page.evaluate(() =>
    fetch('/api/auth/session').then((res) => res.json() as Promise<{ user: { email: string } }>),
  )
  expect(session.user.email).toBe(email)
}

/** An item as GET /api/list gives it. */
export interface ServerItem {
  id: string
  name: string
  quantity: string
  section: string
  boughtAt: string | null
}

/** The items of the session's account, as the server has them (in order of arrival). */
export async function serverItems(page: Page): Promise<ServerItem[]> {
  const res = await page.request.get('/api/list')
  expect(res.status()).toBe(200)
  return ((await res.json()) as { items: ServerItem[] }).items
}

/**
 * The list as the server has it, written like its rows («Tortillas, 1 paquete»)
 * with the section, and a ✓ on what is bought. The screen shows each change at
 * once and sends it after, so a test waits for the server before reloading.
 */
export async function serverList(page: Page): Promise<string[]> {
  const res = await page.request.get('/api/list')
  if (!res.ok()) return [`HTTP ${res.status()}`]
  const { items } = (await res.json()) as { items: ServerItem[] }
  return items.map(
    (item) =>
      `${item.name}${item.quantity ? `, ${item.quantity}` : ''} · ${item.section}${item.boughtAt ? ' ✓' : ''}`,
  )
}

/** Empties the list of the session's account (the account may be shared with other tests). */
export async function clearList(page: Page): Promise<void> {
  const cleared = await page.request.post('/api/list/clear', { data: { scope: 'all' } })
  expect(cleared.ok()).toBe(true)
}

/**
 * The rows of the list on screen, as a screen reader names them («Aguacates, 2»),
 * in the order of the store. What is bought only counts while «Comprado» is open.
 */
export function screenRows(page: Page): Promise<string[]> {
  return page
    .getByRole('checkbox')
    .evaluateAll((boxes) => boxes.map((box) => box.getAttribute('aria-label') ?? ''))
}

/** «Salir», from the menu of the list. */
export async function logout(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Menú' }).click()
  await page.getByRole('menuitem', { name: 'Salir' }).click()
  await expect(page).toHaveURL(/\/entrar$/)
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
