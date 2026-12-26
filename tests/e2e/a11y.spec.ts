import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, test } from '@playwright/test'
import { login, serverItems } from './helpers'

/** Serious and critical problems that axe finds on the page as it is now. */
async function seriousViolations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).analyze()
  return results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map(
      (violation) =>
        `${violation.id} (${violation.impact}): ${violation.nodes
          .map((node) => node.target.join(' '))
          .join(', ')}`,
    )
}

/** The account is shared with other tests: the list starts and ends empty. */
async function emptyList(page: Page): Promise<void> {
  const cleared = await page.request.post('/api/list/clear', {
    data: { scope: 'all' },
    headers: { origin: new URL(page.url()).origin },
  })
  expect(cleared.ok()).toBe(true)
}

const SCHEMES = [
  { scheme: 'light', name: 'claro' },
  { scheme: 'dark', name: 'oscuro' },
] as const

const SCREENS = [
  { name: 'en el ordenador', viewport: { width: 1280, height: 800 } },
  { name: 'en el teléfono (375 px)', viewport: { width: 375, height: 812 } },
] as const

for (const { scheme, name } of SCHEMES) {
  for (const screen of SCREENS) {
    test.describe(`accesibilidad en modo ${name}, ${screen.name}`, () => {
      test.use({ viewport: screen.viewport })

      test('Entrar, Crear cuenta, la lista, la ficha, los atajos, el historial, Ajustes y Conectar, sin infracciones serias', async ({
        page,
      }) => {
        // Without motion, axe never measures a dialog halfway through its fade-in.
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })

        await page.goto('/entrar')
        await expect(page.getByLabel('Contraseña')).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])

        await page.goto('/registro')
        await page.getByRole('button', { name: 'Crear cuenta' }).click()
        await expect(page.getByText('Escribe tu correo.')).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])

        await login(page)
        await emptyList(page)
        await page.reload()
        await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])

        // A list with every section, something bought and «Comprado» open.
        const add = page.getByLabel('Añadir a la lista')
        await add.fill('2 aguacates, leche, pechuga de pollo, café, pan')
        await add.press('Enter')
        await expect(page.getByRole('checkbox')).toHaveCount(5)
        await page.getByRole('checkbox', { name: 'Pan' }).click()
        await page.getByRole('button', { name: 'Comprado · 1' }).click()
        await expect(page.getByRole('checkbox', { name: 'Pan' })).toBeChecked()
        expect(await seriousViolations(page)).toEqual([])

        // The suggestions under «Añadir…».
        await add.fill('le')
        await expect(page.getByRole('option', { name: 'Leche, en la lista' })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])
        await add.fill('')

        // The sheet, from the keyboard («e» on a row).
        await page.getByRole('checkbox', { name: 'Leche' }).focus()
        await page.keyboard.press('e')
        await expect(page.getByRole('dialog', { name: 'Editar Leche' })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])
        await page.keyboard.press('Escape')
        await expect(page.getByRole('dialog')).toHaveCount(0)

        // «Atajos de teclado» («?»).
        await page.keyboard.press('?')
        await expect(page.getByRole('dialog', { name: 'Atajos de teclado' })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])
        await page.keyboard.press('Escape')

        // «Borrado · Deshacer».
        await page.getByRole('checkbox', { name: 'Café' }).focus()
        await page.keyboard.press('Delete')
        await expect(page.getByRole('button', { name: 'Deshacer' })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])

        // «Historial»: this month with what was marked, a product, and a search with several names and with none.
        await page.goto('/historial')
        const bread = page.getByRole('link', { name: /^Pan \d+ (vez|veces), / })
        await expect(bread).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])
        await bread.click()
        await expect(page.getByRole('heading', { name: 'Pan', level: 1 })).toBeVisible()
        await expect(page.getByRole('region', { name: 'Cada compra' })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])
        // A search that adds up several names.
        const headers = { origin: new URL(page.url()).origin }
        const added = await page.request.post('/api/items', {
          data: { items: [{ name: 'Pan de ajo' }] },
          headers,
        })
        expect(added.ok()).toBe(true)
        const garlic = (await serverItems(page)).find((item) => item.name === 'Pan de ajo')
        const marked = await page.request.patch(`/api/items/${garlic?.id}`, {
          data: { bought: true },
          headers,
        })
        expect(marked.ok()).toBe(true)
        const search = page.getByLabel('Buscar un producto')
        await search.fill('pan')
        await search.press('Enter')
        await expect(page.getByRole('region', { name: 'Uno por uno' })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])
        await search.fill('dragón')
        await search.press('Enter')
        await expect(
          page.getByRole('heading', { name: 'No hay compras con «dragón»' }),
        ).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])

        await page.goto('/ajustes')
        await expect(page.getByRole('heading', { name: 'Ajustes', level: 1 })).toBeVisible()
        await expect(page.getByRole('button', { name: /Crear token/ })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])

        // «Conectar», as an app that asks for the list (OAuth) shows it.
        const origin = new URL(page.url()).origin
        const registered = await page.request.post('/oauth/register', {
          data: {
            client_name: 'App de prueba',
            redirect_uris: [`${origin}/vuelta`],
            token_endpoint_auth_method: 'none',
          },
        })
        expect(registered.status()).toBe(201)
        const { client_id: clientId } = (await registered.json()) as { client_id: string }
        const request = new URLSearchParams({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: `${origin}/vuelta`,
          // The example challenge of RFC 7636: nothing is exchanged here.
          code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
          code_challenge_method: 'S256',
          state: 'a11y',
        })
        await page.goto(`/oauth/authorize?${request}`)
        await expect(page.getByRole('button', { name: 'Permitir' })).toBeVisible()
        expect(await seriousViolations(page)).toEqual([])

        await emptyList(page)
      })
    })
  }
}
