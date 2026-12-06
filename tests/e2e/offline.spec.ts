import { expect, type Page, test } from '@playwright/test'
import { login } from './helpers'

/** The list as the server has it, with what is bought marked (✓). */
async function serverRows(page: Page): Promise<string[]> {
  const res = await page.request.get('/api/list')
  if (!res.ok()) return [`HTTP ${res.status()}`]
  const { items } = (await res.json()) as { items: { name: string; boughtAt: string | null }[] }
  return items.map((item) => `${item.name}${item.boughtAt ? ' ✓' : ''}`)
}

/** Logged in with an empty list, and the app able to open without a network. */
async function readyForTheStore(page: Page): Promise<void> {
  await login(page)
  // The account is shared with other tests: start from an empty list.
  const cleared = await page.request.post('/api/list/clear', { data: { scope: 'all' } })
  expect(cleared.ok()).toBe(true)
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state))
    .toBe('activated')
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true)
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()
}

test('sin señal: marcar, añadir y borrar; los cambios esperan aunque se cierre la app y se envían al volver', async ({
  page,
  context,
}) => {
  await readyForTheStore(page)
  const add = page.getByLabel('Añadir a la lista')
  await add.fill('leche, pan, huevos')
  await add.press('Enter')
  await expect.poll(() => serverRows(page)).toEqual(['Leche', 'Pan', 'Huevos'])

  // In the store, without a network: it says so at once, and everything still works.
  await context.setOffline(true)
  await expect(page.getByText('Sin conexión', { exact: true })).toBeVisible()
  await page.getByRole('checkbox', { name: 'Leche' }).click()
  await add.fill('café')
  await add.press('Enter')
  await page.getByRole('button', { name: 'Editar Pan' }).click()
  await page
    .getByRole('dialog', { name: 'Editar Pan' })
    .getByRole('button', { name: 'Borrar' })
    .click()
  await expect(page.getByText('Sin conexión · 3 cambios por enviar')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Café' })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Pan', exact: true })).toHaveCount(0)

  // Closed and opened again, still without a network: the list and what waits are there.
  // (The server is not checked meanwhile: with the service worker in charge,
  // Chromium can still let out a request it reports as failed, which neither
  // its offline mode nor Playwright's routing stop. Sending a change again is
  // harmless anyway, as a phone with bad signal may do.)
  await page.reload()
  await expect(page.getByText('Sin conexión · 3 cambios por enviar')).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(2)
  await expect(page.getByRole('checkbox').nth(0)).toHaveAccessibleName('Huevos')
  await expect(page.getByRole('checkbox').nth(1)).toHaveAccessibleName('Café')
  await expect(page.getByRole('button', { name: 'Comprado · 1' })).toBeVisible()

  // The signal is back: it all goes, in order, and the screen matches the server.
  await context.setOffline(false)
  await expect.poll(() => serverRows(page)).toEqual(['Leche ✓', 'Huevos', 'Café'])
  await expect(page.getByText(/Sin conexión|Enviando/)).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('checkbox')).toHaveCount(2)
  await expect(page.getByRole('checkbox').nth(0)).toHaveAccessibleName('Huevos')
  await expect(page.getByRole('checkbox').nth(1)).toHaveAccessibleName('Café')
  await page.getByRole('button', { name: 'Comprado · 1' }).click()
  await expect(page.getByRole('checkbox', { name: 'Leche' })).toBeChecked()
})

test('lo que cambia fuera de la app (como Claude) aparece solo en la pestaña abierta', async ({
  page,
}) => {
  await readyForTheStore(page)

  // Added from outside the app, through the API, as the MCP will.
  const added = await page.request.post('/api/items', {
    data: { items: [{ name: 'Mantequilla' }, { name: 'Pan dulce' }] },
  })
  expect(added.ok()).toBe(true)
  await expect(page.getByRole('checkbox', { name: 'Mantequilla' })).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByRole('checkbox', { name: 'Pan dulce' })).toBeVisible()
})
