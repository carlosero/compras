import { expect, test } from '@playwright/test'
import { clearList, login, serverList } from './helpers'

test('el historial: lo marcado en la lista sale en este mes, con su detalle y en la búsqueda; lo marcado sin conexión, al volver la señal', async ({
  page,
  context,
}) => {
  // The shared account already has purchases from other tests, and clearing the
  // list keeps them: a name of this run only, so that its times are known.
  const run = Date.now()
  const name = `Alcaparras ${run}`

  await login(page)
  await clearList(page)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()
  const add = page.getByLabel('Añadir a la lista')
  await add.fill(`2 frascos de alcaparras ${run}`)
  await add.press('Enter')
  await page.getByRole('checkbox', { name: `${name}, 2 frascos` }).click()
  await expect(page.getByRole('button', { name: 'Comprado · 1' })).toBeVisible()

  // At once, without waiting for the server: the screen catches up on its own.
  const openHistory = async () => {
    await page.getByRole('button', { name: 'Menú' }).click()
    await page.getByRole('menuitem', { name: 'Historial' }).click()
    await expect(page).toHaveURL(/\/historial$/)
    await expect(page.getByRole('heading', { name: 'Historial', level: 1 })).toBeVisible()
  }
  await openHistory()
  const row = page.getByRole('link', { name: new RegExp(`^${name} 1 vez, última vez: `) })
  await expect(row).toBeVisible()
  // This month: there is none after it.
  await expect(page.getByRole('button', { name: 'Mes siguiente' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )

  // Its detail. The times are also in what a screen reader hears: only in their region.
  await row.click()
  await expect(page).toHaveURL(/\/historial\?producto=/)
  await expect(page.getByRole('heading', { name, level: 1, exact: true })).toBeFocused()
  const total = page.getByRole('region', { name: 'En total' })
  await expect(total.getByText('1 vez', { exact: true })).toBeVisible()
  await expect(total.getByText(/^Sin promedio/)).toBeVisible()
  const months = page.getByRole('region', { name: 'Veces por mes' }).getByRole('listitem')
  // None before the first purchase: in a new database, only this one.
  await expect(months).toHaveCount(1)
  await expect(months).toHaveText(/ \d{4}\s+1$/)
  const purchases = page.getByRole('region', { name: 'Cada compra' }).getByRole('listitem')
  await expect(purchases).toHaveCount(1)
  await expect(purchases).toHaveText(/^\d+ de \p{L}+\s+2 frascos$/u)

  // Back in the month, on the row it left from.
  await page.getByRole('link', { name: 'Historial', exact: true }).click()
  await expect(page).toHaveURL(/\/historial$/)
  await expect(row).toBeFocused()

  // The search: whole words, in any order and without capitals.
  const search = page.getByLabel('Buscar un producto')
  await search.fill(`${run} alcaparras`)
  await search.press('Enter')
  await expect(page).toHaveURL(/\/historial\?buscar=/)
  await expect(
    page.getByRole('heading', { name: `«${run} alcaparras»`, level: 1, exact: true }),
  ).toBeVisible()
  await expect(page.getByText(`${name} · Pasillos`, { exact: true })).toBeVisible()
  await expect(total.getByText('1 vez', { exact: true })).toBeVisible()

  // Without a network, opened again from the list with something else marked
  // there: it says so, with what waits to be sent, and offers to retry.
  await page.getByRole('link', { name: 'Historial', exact: true }).click()
  await page.getByRole('link', { name: 'Lista', exact: true }).click()
  await expect(add).toBeVisible()
  await context.setOffline(true)
  await add.fill(`3 latas de aceitunas ${run}`)
  await add.press('Enter')
  await page.getByRole('checkbox', { name: `Aceitunas ${run}, 3 latas` }).click()
  await openHistory()
  await expect(page.getByText('Sin conexión · 2 cambios por enviar')).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Sin conexión')
  await expect(page.getByRole('alert')).toContainText('El historial necesita señal.')
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible()
  await expect(row).toHaveCount(0)

  // The signal is back: without touching anything, what waited is sent and it is all there.
  await context.setOffline(false)
  await expect(row).toBeVisible()
  await expect(
    page.getByRole('link', { name: new RegExp(`^Aceitunas ${run} 1 vez, última vez: `) }),
  ).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText(/por enviar|Enviando/)).toHaveCount(0)

  await clearList(page)
  await expect.poll(() => serverList(page)).toEqual([])
})
