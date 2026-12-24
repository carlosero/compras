import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test'
import { clearList, login, screenRows } from './helpers'

const MCP_HEADERS = {
  accept: 'application/json, text/event-stream',
  'content-type': 'application/json',
}

/** The JSON-RPC answer of /mcp, whether it came as JSON or as one SSE event. */
async function rpcResult<T>(res: APIResponse): Promise<T> {
  const body = await res.text()
  const json = body.trimStart().startsWith('{')
    ? body
    : (body
        .split('\n')
        .find((line) => line.startsWith('data: '))
        ?.slice('data: '.length) ?? '{}')
  return (JSON.parse(json) as { result: T }).result
}

interface ToolResult<T> {
  content: { type: string; text: string }[]
  structuredContent: T
  isError?: boolean
}

let nextId = 1

/** A JSON-RPC request to /mcp with a personal token in `x-api-key`, as Claude Code sends it. */
function mcp(request: APIRequestContext, token: string, method: string, params?: object) {
  return request.post('/mcp', {
    headers: { ...MCP_HEADERS, 'x-api-key': token },
    data: { jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) },
  })
}

/** Calls a tool and gives back what it did as data; it must not fail. */
async function callTool<T>(
  request: APIRequestContext,
  token: string,
  name: string,
  args: object,
): Promise<ToolResult<T>> {
  const res = await mcp(request, token, 'tools/call', { name, arguments: args })
  expect(res.status()).toBe(200)
  const result = await rpcResult<ToolResult<T>>(res)
  expect(result.isError ?? false).toBe(false)
  return result
}

test('el MCP con un token personal: crearlo en Ajustes, las 6 herramientas ven y cambian la lista en pantalla, y revocado ya no entra', async ({
  page,
  request,
}) => {
  await login(page)
  // The account is shared with other tests: start from an empty list.
  await clearList(page)

  // Ajustes › «Tokens personales» › «Crear token»: shown once, in the dialog.
  const tokenName = 'Pruebas de punta a punta'
  await page.goto('/ajustes')
  const tokens = page.getByRole('region', { name: 'Tokens personales' })
  await tokens.getByRole('button', { name: 'Crear token' }).click()
  const create = page.getByRole('dialog', { name: 'Crear un token' })
  await create.getByLabel('Nombre').fill(tokenName)
  await create.getByRole('button', { name: 'Crear' }).click()
  const shown = page.getByRole('dialog', { name: 'Tu token' })
  await expect(shown.getByText('Cópialo ahora: es la única vez que se muestra.')).toBeVisible()
  const token = (await shown.locator('code').first().textContent())?.trim() ?? ''
  expect(token).toMatch(/^cpat_[A-Za-z0-9_-]{43}$/)
  await expect(shown.locator('code').nth(1)).toContainText('x-api-key: cpat_')
  await shown.getByRole('button', { name: 'Listo' }).click()
  await expect(tokens.getByText(tokenName)).toBeVisible()

  // The `request` fixture has no session cookie: only the token opens the list.
  const listed = await mcp(request, token, 'tools/list')
  expect(listed.status()).toBe(200)
  const { tools } = await rpcResult<{ tools: { name: string }[] }>(listed)
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    'add_items',
    'clear_list',
    'list_items',
    'mark_bought',
    'purchase_history',
    'remove_items',
  ])

  // add_items: each to its section, on its own or the one asked for.
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()
  const added = await callTool<{
    results: { name: string; quantity: string; section: string; outcome: string }[]
  }>(request, token, 'add_items', {
    items: [
      { name: 'Huevos', quantity: '1 docena' },
      { name: 'Queso' },
      { name: 'Galletas' },
      { name: 'Cilantro' },
      { name: 'Salsa verde', section: 'Produce' },
    ],
  })
  expect(
    added.structuredContent.results.map(
      (item) => `${item.name} · ${item.section} · ${item.outcome}`,
    ),
  ).toEqual([
    'Huevos · Dairy · added',
    'Queso · Dairy · added',
    'Galletas · Pasillos · added',
    'Cilantro · Produce · added',
    'Salsa verde · Produce · added',
  ])
  // The open app catches up on its own (it looks every 15 seconds).
  await expect(page.getByRole('checkbox', { name: 'Huevos, 1 docena' })).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByRole('heading', { level: 2 })).toHaveText([
    'Produce · 2',
    'Dairy · 2',
    'Pasillos · 1',
  ])
  await expect
    .poll(() => screenRows(page))
    .toEqual(['Cilantro', 'Salsa verde', 'Huevos, 1 docena', 'Queso', 'Galletas'])

  // list_items: what is missing, all of it or one section.
  const pending = await callTool<{ items: { name: string }[] }>(request, token, 'list_items', {})
  expect(pending.structuredContent.items.map((item) => item.name)).toEqual([
    'Cilantro',
    'Salsa verde',
    'Huevos',
    'Queso',
    'Galletas',
  ])
  expect(pending.content[0]?.text).toContain('Pendiente (5)')
  const dairy = await callTool<{ items: { name: string }[] }>(request, token, 'list_items', {
    section: 'Dairy',
  })
  expect(dairy.structuredContent.items.map((item) => item.name)).toEqual(['Huevos', 'Queso'])

  // mark_bought: by name, without minding plurals or capitals.
  const marked = await callTool<{ changed: string[]; notFound: string[] }>(
    request,
    token,
    'mark_bought',
    { items: ['huevo', 'QUESO'] },
  )
  expect(marked.structuredContent).toMatchObject({ changed: ['Huevos', 'Queso'], notFound: [] })
  await page.reload()
  await expect(page.getByText('3 por comprar')).toBeVisible()
  await page.getByRole('button', { name: 'Comprado · 2' }).click()
  await expect(page.getByRole('checkbox', { name: 'Huevos, 1 docena' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Queso' })).toBeChecked()

  // purchase_history: what was just marked is there.
  const history = await callTool<{ times: number; products: { name: string }[] }>(
    request,
    token,
    'purchase_history',
    { search: ['huevo'] },
  )
  expect(history.structuredContent.products.map((product) => product.name)).toContain('Huevos')
  expect(history.structuredContent.times).toBeGreaterThanOrEqual(1)

  // remove_items: what is not there is said, and nothing else changes.
  const removed = await callTool<{ removed: string[]; notFound: string[] }>(
    request,
    token,
    'remove_items',
    { items: ['galletas', 'chocolate'] },
  )
  expect(removed.structuredContent).toMatchObject({
    removed: ['Galletas'],
    notFound: ['chocolate'],
  })
  await page.reload()
  await expect(page.getByText('2 por comprar')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Galletas' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: /Pasillos/ })).toHaveCount(0)

  // clear_list: first what is bought, then everything.
  const clearedBought = await callTool<{ removed: number }>(request, token, 'clear_list', {
    scope: 'bought',
  })
  expect(clearedBought.structuredContent.removed).toBe(2)
  await page.reload()
  await expect(page.getByRole('button', { name: /Comprado/ })).toHaveCount(0)
  await expect.poll(() => screenRows(page)).toEqual(['Cilantro', 'Salsa verde'])

  const clearedAll = await callTool<{ removed: number }>(request, token, 'clear_list', {
    scope: 'all',
  })
  expect(clearedAll.structuredContent.removed).toBe(2)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Tu lista está vacía' })).toBeVisible()

  // Revoked in Ajustes, the token no longer opens anything.
  await page.goto('/ajustes')
  await tokens.getByRole('button', { name: `Revocar ${tokenName}` }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revocar' }).click()
  await expect(page.getByText('Token revocado')).toBeVisible()
  await expect(tokens.getByText(tokenName)).toHaveCount(0)
  const refused = await mcp(request, token, 'tools/list')
  expect(refused.status()).toBe(401)
  expect(refused.headers()['www-authenticate']).toContain('error="invalid_token"')
})
