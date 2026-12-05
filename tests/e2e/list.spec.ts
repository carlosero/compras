import { expect, test } from '@playwright/test'
import { login } from './helpers'

test('la lista: añadir varios, marcar, editar, borrar y deshacer, quitar comprados y vaciar', async ({
  page,
}) => {
  await login(page, 'lista@compras.test')
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()

  const add = page.getByLabel('Añadir a la lista')
  await add.fill('leche, 2 aguacates, café')
  await add.press('Enter')
  await expect(page.getByRole('checkbox')).toHaveCount(3)
  await expect(page.getByText('3 por comprar')).toBeVisible()

  // Tapping a row marks it; it goes down to «Comprado», folded.
  await page.getByRole('checkbox', { name: 'Leche' }).click()
  await expect(page.getByText('2 por comprar')).toBeVisible()
  await page.getByRole('button', { name: 'Comprado · 1' }).click()
  await expect(page.getByRole('checkbox', { name: 'Leche' })).toBeChecked()

  // The sheet: quantity and section.
  await page.getByRole('button', { name: 'Editar Aguacates' }).click()
  const sheet = page.getByRole('dialog', { name: 'Editar Aguacates' })
  await sheet.getByLabel('Cantidad').fill('3')
  await sheet.getByRole('button', { name: 'Produce' }).click()
  await sheet.getByRole('button', { name: 'Listo' }).click()
  await expect(page.getByRole('heading', { name: 'Produce · 1' })).toBeVisible()

  // It is all on the server.
  await page.reload()
  await expect(page.getByRole('checkbox', { name: 'Aguacates, 3' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Comprado · 1' })).toBeVisible()

  // «Borrar», and «Deshacer» brings it back.
  await page.getByRole('button', { name: 'Editar Café' }).click()
  await page
    .getByRole('dialog', { name: 'Editar Café' })
    .getByRole('button', { name: 'Borrar' })
    .click()
  await expect(page.getByRole('checkbox', { name: 'Café' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Deshacer' }).click()
  await expect(page.getByRole('checkbox', { name: 'Café' })).toBeVisible()

  await page.getByRole('button', { name: 'Quitar comprados' }).click()
  await expect(page.getByText('1 quitado')).toBeVisible()
  await expect(page.getByRole('button', { name: /Comprado/ })).toHaveCount(0)

  await page.getByRole('button', { name: 'Menú' }).click()
  await page.getByRole('menuitem', { name: 'Vaciar la lista' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Vaciar' }).click()
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()
  await expect(page.getByText('Lista vaciada')).toBeVisible()

  await expect
    .poll(() => page.evaluate(() => fetch('/api/list').then((res) => res.json())))
    .toMatchObject({ items: [] })
})
