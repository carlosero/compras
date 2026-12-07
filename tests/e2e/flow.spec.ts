import { expect, type Page, test } from '@playwright/test'
import { E2E_EMAIL, E2E_PASSWORD } from './constants'
import {
  clearList,
  expectSignedIn,
  login,
  logout,
  screenRows,
  serverItems,
  serverList,
} from './helpers'

// An account of its own, made through «Crear cuenta». It is the third and last
// new account of a run (see ensureAccount): the other tests use E2E_EMAIL, and
// accounts.spec.ts makes one more.
const FLOW_EMAIL = 'flujo@compras.test'

/** The section headings of the list, in the order of the store. */
function sectionHeadings(page: Page) {
  return page.getByRole('heading', { level: 2 })
}

test('el flujo completo: crear cuenta, añadir con cantidades, clasificar, corregir, sugerencias, marcar, sin conexión, quitar comprados, vaciar y salir', async ({
  page,
  context,
}) => {
  // A new account, from «Entrar» › «Crear cuenta».
  await page.goto('/')
  await expect(page).toHaveURL(/\/entrar$/)
  await page.getByRole('link', { name: 'Crear cuenta' }).click()
  await page.getByLabel('Correo').fill(FLOW_EMAIL)
  await page.getByLabel('Contraseña', { exact: true }).fill(E2E_PASSWORD)
  await page.getByLabel('Repite la contraseña').fill(E2E_PASSWORD)
  await page.getByRole('button', { name: 'Crear cuenta' }).click()
  await expectSignedIn(page, FLOW_EMAIL)
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()

  // Several at once, with their quantities: each goes to its section on its own.
  const add = page.getByLabel('Añadir a la lista')
  await add.fill('2 aguacates, 1 litro de leche, pechuga de pollo, café, flor de jamaica')
  await add.press('Enter')
  await expect(page.getByText('5 por comprar')).toBeVisible()
  await expect(sectionHeadings(page)).toHaveText([
    'Produce · 1',
    'Dairy · 1',
    'Carnes · 1',
    'Pasillos · 2',
  ])
  await expect
    .poll(() => screenRows(page))
    .toEqual(['Aguacates, 2', 'Leche, 1 litro', 'Pechuga de pollo', 'Café', 'Flor de jamaica'])
  await expect
    .poll(() => serverList(page))
    .toEqual([
      'Aguacates, 2 · produce',
      'Leche, 1 litro · dairy',
      'Pechuga de pollo · meat',
      'Café · aisles',
      'Flor de jamaica · aisles',
    ])

  // The flor de jamaica is sold with the fruit: moved in its sheet, the list learns it.
  await page.getByRole('button', { name: 'Editar Flor de jamaica' }).click()
  const sheet = page.getByRole('dialog', { name: 'Editar Flor de jamaica' })
  await sheet.getByRole('button', { name: 'Produce' }).click()
  await expect(
    sheet.getByText('La próxima vez, «Flor de jamaica» irá directo a Produce.'),
  ).toBeVisible()
  await sheet.getByRole('button', { name: 'Listo' }).click()
  await expect(sectionHeadings(page)).toHaveText([
    'Produce · 2',
    'Dairy · 1',
    'Carnes · 1',
    'Pasillos · 1',
  ])
  await expect.poll(() => serverList(page)).toContain('Flor de jamaica · produce')

  // Gone from the list and added again, it goes straight to Produce.
  await page.getByRole('button', { name: 'Editar Flor de jamaica' }).click()
  await page
    .getByRole('dialog', { name: 'Editar Flor de jamaica' })
    .getByRole('button', { name: 'Borrar' })
    .click()
  await expect(page.getByRole('checkbox', { name: 'Flor de jamaica' })).toHaveCount(0)
  await expect.poll(() => serverList(page)).not.toContain('Flor de jamaica · produce')
  // While typing, the suggestion already shows where it goes.
  await add.fill('flor')
  await expect(page.getByRole('option', { name: 'Flor de jamaica, Produce' })).toBeVisible()
  await add.fill('flor de jamaica')
  await add.press('Enter')
  await expect(page.getByRole('heading', { name: 'Produce · 2' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Pasillos · 1' })).toBeVisible()
  await expect.poll(() => serverList(page)).toContain('Flor de jamaica · produce')

  // A suggestion with a quantity in front: what is already on the list takes it.
  await add.fill('3 agu')
  await expect(page.getByRole('option', { name: 'Aguacates, en la lista' })).toBeVisible()
  await add.press('ArrowDown')
  await expect(page.getByRole('option', { name: 'Aguacates, en la lista' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await add.press('Enter')
  await expect(add).toHaveValue('')
  await expect(page.getByRole('checkbox', { name: 'Aguacates, 3' })).toBeVisible()
  await expect(page.getByText('5 por comprar')).toBeVisible()
  await expect.poll(() => serverList(page)).toContain('Aguacates, 3 · produce')

  // In the store: a tap marks what goes into the cart.
  await page.getByRole('checkbox', { name: 'Leche, 1 litro' }).click()
  await expect(page.getByText('4 por comprar')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Comprado · 1' })).toBeVisible()
  await expect.poll(() => serverList(page)).toContain('Leche, 1 litro · dairy ✓')

  // Without signal, it all still works, and waits to be sent. (The server is
  // not checked meanwhile: see offline.spec.ts.)
  await context.setOffline(true)
  await expect(page.getByText('Sin conexión', { exact: true })).toBeVisible()
  await page.getByRole('checkbox', { name: 'Aguacates, 3' }).click()
  await page.getByRole('checkbox', { name: 'Café' }).click()
  await add.fill('tortillas')
  await add.press('Enter')
  await expect(page.getByText('Sin conexión · 3 cambios por enviar')).toBeVisible()
  await expect(page.getByText('3 por comprar')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Comprado · 3' })).toBeVisible()

  // The signal is back: it all goes, and the server has the same list.
  await context.setOffline(false)
  await expect
    .poll(() => serverList(page))
    .toEqual([
      'Aguacates, 3 · produce ✓',
      'Leche, 1 litro · dairy ✓',
      'Pechuga de pollo · meat',
      'Café · aisles ✓',
      'Flor de jamaica · produce',
      'Tortillas · aisles',
    ])
  await expect(page.getByText(/Sin conexión|Enviando/)).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('3 por comprar')).toBeVisible()
  // What is bought waits folded under «Comprado»: the rows are what is left.
  await expect
    .poll(() => screenRows(page))
    .toEqual(['Flor de jamaica', 'Pechuga de pollo', 'Tortillas'])

  // «Quitar comprados»: the three bought go.
  await page.getByRole('button', { name: 'Quitar comprados' }).click()
  await expect(page.getByText('3 quitados')).toBeVisible()
  await expect(page.getByRole('button', { name: /Comprado/ })).toHaveCount(0)
  await expect
    .poll(() => serverList(page))
    .toEqual(['Pechuga de pollo · meat', 'Flor de jamaica · produce', 'Tortillas · aisles'])

  // «Vaciar la lista», with its confirmation.
  await page.getByRole('button', { name: 'Menú' }).click()
  await page.getByRole('menuitem', { name: 'Vaciar la lista' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Vaciar' }).click()
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()
  await expect(page.getByText('Lista vaciada')).toBeVisible()
  await expect.poll(() => serverList(page)).toEqual([])

  // «Salir»: the session is over, here and on the server.
  await logout(page)
  expect((await page.request.get('/api/list')).status()).toBe(401)
  await page.goto('/')
  await expect(page).toHaveURL(/\/entrar$/)
})

test('dos cuentas no se ven entre sí: ni en pantalla ni por la API', async ({ browser }) => {
  // Each account in a browser of its own.
  const flowContext = await browser.newContext()
  const sharedContext = await browser.newContext()
  const flow = await flowContext.newPage()
  const shared = await sharedContext.newPage()

  await login(flow, FLOW_EMAIL)
  await login(shared, E2E_EMAIL)
  await clearList(flow)
  await clearList(shared)

  const addTo = async (page: Page, text: string) => {
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()
    const add = page.getByLabel('Añadir a la lista')
    await add.fill(text)
    await add.press('Enter')
  }
  await addTo(flow, 'manzanas, yogurt')
  await addTo(shared, 'jamón, arroz')
  await expect.poll(() => serverList(flow)).toEqual(['Manzanas · produce', 'Yogurt · dairy'])
  await expect.poll(() => serverList(shared)).toEqual(['Jamón · meat', 'Arroz · aisles'])

  // On screen, each one only its own.
  for (const page of [flow, shared]) await page.reload()
  await expect.poll(() => screenRows(flow)).toEqual(['Manzanas', 'Yogurt'])
  await expect.poll(() => screenRows(shared)).toEqual(['Jamón', 'Arroz'])

  // Through the API, with the real id of the other's item: it does not exist for you.
  const [ham] = await serverItems(shared)
  if (!ham) throw new Error('The shared account has no items')
  const patched = await flow.request.patch(`/api/items/${ham.id}`, {
    data: { bought: true, section: 'produce' },
  })
  expect(patched.status()).toBe(404)
  // Removing is idempotent (what is not yours is not there): it answers, and changes nothing.
  // (JSON, as the CSRF guard asks of anything that changes data.)
  const removed = await flow.request.delete(`/api/items/${ham.id}`, { data: {} })
  expect(removed.status()).toBe(200)
  expect(await serverList(shared)).toEqual(['Jamón · meat', 'Arroz · aisles'])
  expect(await serverList(flow)).toEqual(['Manzanas · produce', 'Yogurt · dairy'])

  // Emptying one list leaves the other as it was.
  await clearList(flow)
  expect(await serverList(shared)).toEqual(['Jamón · meat', 'Arroz · aisles'])
  await shared.reload()
  await expect(shared.getByRole('heading', { name: 'Carnes · 1' })).toBeVisible()
  await expect.poll(() => screenRows(shared)).toEqual(['Jamón', 'Arroz'])

  await clearList(shared)
  await flowContext.close()
  await sharedContext.close()
})
