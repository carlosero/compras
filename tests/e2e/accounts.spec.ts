import { expect, test } from '@playwright/test'
import { E2E_EMAIL, E2E_PASSWORD } from './constants'
import { ensureAccount, expectSignedIn } from './helpers'

test('crear cuenta, salir, entrar, recargar y seguir dentro', async ({ page }) => {
  const email = 'ana@compras.test'

  // Without a session, the app goes to «Entrar», which links to «Crear cuenta».
  await page.goto('/')
  await expect(page).toHaveURL(/\/entrar$/)
  await page.getByRole('link', { name: 'Crear cuenta' }).click()
  await expect(page).toHaveTitle('Crear cuenta · Compras')
  await expect(page.getByText('No hay forma de recuperarla')).toBeVisible()

  await page.getByLabel('Correo').fill(email.toUpperCase())
  await page.getByLabel('Contraseña', { exact: true }).fill(E2E_PASSWORD)
  await page.getByLabel('Repite la contraseña').fill(E2E_PASSWORD)
  await page.getByRole('button', { name: 'Crear cuenta' }).click()
  await expectSignedIn(page, email)

  const cookies = await page.context().cookies()
  expect(cookies.find((cookie) => cookie.name === 'compras_session')).toMatchObject({
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
  })

  await page.getByRole('button', { name: 'Salir' }).click()
  await expect(page).toHaveURL(/\/entrar$/)

  await page.getByLabel('Correo').fill(email)
  await page.getByLabel('Contraseña').fill('no-es-la-clave')
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page.getByRole('alert')).toContainText('no son correctos')

  await page.getByLabel('Contraseña').fill(E2E_PASSWORD)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expectSignedIn(page, email)

  await page.reload()
  await expectSignedIn(page, email)
})

test('sin sesión, una página propia pide entrar y luego vuelve a ella', async ({ page }) => {
  expect((await page.request.get('/api/list')).status()).toBe(401)

  await page.goto('/no-existe?a=1')
  await expect(page).toHaveURL(/\/entrar\?next=%2Fno-existe%3Fa%3D1$/)
  await ensureAccount(page)
  await page.getByLabel('Correo').fill(E2E_EMAIL)
  await page.getByLabel('Contraseña').fill(E2E_PASSWORD)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).toHaveURL(/\/no-existe\?a=1$/)
  await expect(page.getByRole('heading', { name: 'Esta página no existe' })).toBeVisible()
})
