import { expect, test } from '@playwright/test'

test('the built app loads and the API is healthy', async ({ page, request }) => {
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  // Without a session, the app opens on «Entrar».
  await page.goto('/')
  await expect(page).toHaveTitle('Entrar · Compras')
  await expect(page.getByRole('heading', { name: 'Compras' })).toBeVisible()

  const health = await request.get('/api/health')
  expect(health.status()).toBe(200)
  expect(await health.json()).toMatchObject({ ok: true })

  expect(errors, errors.join('\n')).toEqual([])
})
