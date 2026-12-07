import { expect, test } from '@playwright/test'
import { clearList, login, serverList } from './helpers'

test('la lista: añadir varios a sus secciones, marcar, editar, borrar y deshacer, quitar comprados y vaciar', async ({
  page,
}) => {
  // The shared account: a run can only create 3 (see ensureAccount), and the
  // complete flow (flow.spec.ts) needs one of its own.
  await login(page)
  await clearList(page)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()

  const add = page.getByLabel('Añadir a la lista')
  await add.fill('leche, 2 aguacates, tortillas, pechuga de pollo')
  await add.press('Enter')
  await expect(page.getByRole('checkbox')).toHaveCount(4)
  await expect(page.getByText('4 por comprar')).toBeVisible()
  // Each one in its section, in the order of the store.
  await expect(page.getByRole('heading', { level: 2 })).toHaveText([
    'Produce · 1',
    'Dairy · 1',
    'Carnes · 1',
    'Pasillos · 1',
  ])

  // Tapping a row marks it; it goes down to «Comprado», folded.
  await page.getByRole('checkbox', { name: 'Leche' }).click()
  await expect(page.getByText('3 por comprar')).toBeVisible()
  await page.getByRole('button', { name: 'Comprado · 1' }).click()
  await expect(page.getByRole('checkbox', { name: 'Leche' })).toBeChecked()

  // The sheet: quantity and section; moving it teaches the list.
  await page.getByRole('button', { name: 'Editar Tortillas' }).click()
  const sheet = page.getByRole('dialog', { name: 'Editar Tortillas' })
  await sheet.getByLabel('Cantidad').fill('1 paquete')
  await sheet.getByRole('button', { name: 'Dairy' }).click()
  await expect(sheet.getByText('La próxima vez, «Tortillas» irá directo a Dairy.')).toBeVisible()
  await sheet.getByRole('button', { name: 'Listo' }).click()
  await expect(page.getByRole('heading', { name: 'Dairy · 1' })).toBeVisible()
  await expect(page.getByRole('heading', { name: /Pasillos/ })).toHaveCount(0)

  // It is all on the server.
  await expect.poll(() => serverList(page)).toContain('Tortillas, 1 paquete · dairy')
  await page.reload()
  await expect(page.getByRole('checkbox', { name: 'Tortillas, 1 paquete' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Comprado · 1' })).toBeVisible()

  // «Borrar», and «Deshacer» brings it back.
  const remove = async (name: string) => {
    await page.getByRole('button', { name: `Editar ${name}` }).click()
    await page
      .getByRole('dialog', { name: `Editar ${name}` })
      .getByRole('button', { name: 'Borrar' })
      .click()
  }
  await remove('Aguacates')
  await expect(page.getByRole('checkbox', { name: 'Aguacates, 2' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Deshacer' }).click()
  await expect(page.getByRole('checkbox', { name: 'Aguacates, 2' })).toBeVisible()

  // Gone and added again, the tortillas go straight to Dairy.
  await remove('Tortillas')
  await expect(page.getByRole('heading', { name: /Dairy/ })).toHaveCount(0)
  await add.fill('tortillas')
  await add.press('Enter')
  await expect(page.getByRole('heading', { name: 'Dairy · 1' })).toBeVisible()
  await expect.poll(() => serverList(page)).toContain('Tortillas · dairy')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Dairy · 1' })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Tortillas' })).toBeVisible()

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
