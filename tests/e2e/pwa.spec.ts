import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect, test } from '@playwright/test'
import { login } from './helpers'

interface Manifest {
  id: string
  name: string
  start_url: string
  display: string
  icons: { src: string; sizes: string; purpose?: string }[]
}

test('se instala como app: manifiesto, iconos y service worker; sin red, abre igual y con la lista', async ({
  page,
  context,
}) => {
  await page.goto('/entrar')

  // What Chrome reads to install it, with its icons.
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/manifest.webmanifest',
  )
  const res = await page.request.get('/manifest.webmanifest')
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/manifest+json')
  const manifest = (await res.json()) as Manifest
  expect(manifest).toMatchObject({
    id: '/',
    name: 'Compras',
    short_name: 'Compras',
    start_url: '/',
    scope: '/',
    display: 'standalone',
  })
  expect(manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose ?? 'any'}`)).toEqual([
    '192x192 any',
    '512x512 any',
    '512x512 maskable',
  ])
  const appleIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
  for (const src of [...manifest.icons.map((icon) => icon.src), appleIcon ?? '(none)']) {
    const icon = await page.request.get(src)
    expect(icon.status(), src).toBe(200)
    expect(icon.headers()['content-type'], src).toBe('image/png')
  }

  // The service worker installs itself, and the next load goes through it.
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state))
    .toBe('activated')
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true)

  // Without a network the app still opens (not the browser's error page). With
  // no account on this device yet, it says the server cannot be reached.
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Sin conexión' })).toBeVisible()
  await context.setOffline(false)
  await page.getByRole('button', { name: 'Reintentar' }).click()
  await expect(page.getByLabel('Correo')).toBeVisible()

  // Once someone entered here, it opens with their list, and says it has no connection.
  await login(page)
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByLabel('Añadir a la lista')).toBeVisible()
  await expect(page.getByText('Sin conexión', { exact: true })).toBeVisible()
  await context.setOffline(false)
  await expect(page.getByText('Sin conexión', { exact: true })).toHaveCount(0)
})

test('Chrome la puede instalar: DevTools › Application no muestra errores', async ({ baseURL }) => {
  // Chrome only judges this in a profile of its own (Playwright's usual
  // contexts are like incognito windows) and in the whole browser.
  const profile = mkdtempSync(join(tmpdir(), 'compras-pwa-'))
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', baseURL })
  try {
    const page = context.pages()[0] ?? (await context.newPage())
    await page.goto('/entrar')
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state))
      .toBe('activated')
    const devtools = await context.newCDPSession(page)
    const { errors } = await devtools.send('Page.getAppManifest')
    expect(errors).toEqual([])
    await expect
      .poll(async () => (await devtools.send('Page.getInstallabilityErrors')).installabilityErrors)
      .toEqual([])
  } finally {
    await context.close()
    rmSync(profile, { recursive: true, force: true })
  }
})
