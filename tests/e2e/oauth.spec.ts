import { createHash, randomBytes } from 'node:crypto'
import { type APIRequestContext, type APIResponse, expect, test } from '@playwright/test'
import { E2E_EMAIL, E2E_PASSWORD } from './constants'
import { ensureAccount } from './helpers'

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

function toolsList(request: APIRequestContext, accessToken: string) {
  return request.post('/mcp', {
    headers: { ...MCP_HEADERS, authorization: `Bearer ${accessToken}` },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  })
}

test('un cliente se conecta con OAuth: registro, entrar, Permitir, token y /mcp', async ({
  page,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL ?? '').origin

  // What a client does after the first 401: from the challenge to the metadata.
  const challenge = await request.post('/mcp', {
    headers: MCP_HEADERS,
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  })
  expect(challenge.status()).toBe(401)
  const resourceMetadata = /resource_metadata="([^"]+)"/.exec(
    challenge.headers()['www-authenticate'] ?? '',
  )?.[1]
  expect(resourceMetadata).toBe(`${origin}/.well-known/oauth-protected-resource`)
  const resource = (await (await request.get(resourceMetadata ?? '')).json()) as {
    resource: string
    authorization_servers: string[]
  }
  expect(resource.resource).toBe(`${origin}/mcp`)
  const issuer = resource.authorization_servers[0]
  expect(issuer).toBe(origin)
  const server = (await (
    await request.get(`${issuer}/.well-known/oauth-authorization-server`)
  ).json()) as {
    authorization_endpoint: string
    token_endpoint: string
    registration_endpoint: string
  }

  // Dynamic registration of a public client.
  const redirectUri = `${origin}/vuelta-del-cliente`
  const registered = await request.post(server.registration_endpoint, {
    data: {
      client_name: 'Cliente de prueba',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
  })
  expect(registered.status()).toBe(201)
  const clientId = ((await registered.json()) as { client_id: string }).client_id

  // The authorization, with PKCE: without a session, «Entrar» first and back to «Conectar».
  const verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(12).toString('base64url')
  const authorize = new URL(server.authorization_endpoint)
  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    state,
    scope: 'mcp',
    resource: `${origin}/mcp`,
  }).toString()

  await page.goto('/entrar')
  await ensureAccount(page)
  await page.goto(authorize.toString())
  await expect(page).toHaveURL(/\/entrar\?next=/)
  await page.getByLabel('Correo').fill(E2E_EMAIL)
  await page.getByLabel('Contraseña').fill(E2E_PASSWORD)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).toHaveURL(/\/conectar\?/)
  await expect(page.getByText('Cliente de prueba').first()).toBeVisible()
  await expect(page.getByText(E2E_EMAIL).first()).toBeVisible()
  // Where the code goes, whatever name the client gave itself.
  await expect(page.getByText(/Al permitir, volverás a/)).toContainText(new URL(origin).host)

  // «Permitir»: back to the client with the code and its state.
  const back = page.waitForURL((url) => url.pathname === '/vuelta-del-cliente')
  await page.getByRole('button', { name: 'Permitir' }).click()
  await back
  const answer = new URL(page.url()).searchParams
  expect(answer.get('state')).toBe(state)
  expect(answer.get('iss')).toBe(origin)
  const code = answer.get('code') ?? ''
  expect(code).toMatch(/^coc_/)

  // The code for the tokens; it only works once.
  const exchange = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource: `${origin}/mcp`,
  }
  const tokenRes = await request.post(server.token_endpoint, { form: exchange })
  expect(tokenRes.status()).toBe(200)
  const tokens = (await tokenRes.json()) as {
    access_token: string
    refresh_token: string
    token_type: string
    expires_in: number
  }
  expect(tokens.token_type).toBe('Bearer')
  expect(tokens.expires_in).toBe(3600)
  expect((await request.post(server.token_endpoint, { form: exchange })).status()).toBe(400)

  // The MCP with the access token… which the reused code above has just revoked.
  expect((await toolsList(request, tokens.access_token)).status()).toBe(401)

  // So again from the start, as a client would after an invalid_grant.
  await page.goto(authorize.toString())
  await expect(page).toHaveURL(/\/conectar\?/)
  const again = page.waitForURL((url) => url.pathname === '/vuelta-del-cliente')
  await page.getByRole('button', { name: 'Permitir' }).click()
  await again
  const secondCode = new URL(page.url()).searchParams.get('code') ?? ''
  const fresh = await request.post(server.token_endpoint, {
    form: { ...exchange, code: secondCode },
  })
  expect(fresh.status()).toBe(200)
  const live = (await fresh.json()) as { access_token: string; refresh_token: string }

  const listed = await toolsList(request, live.access_token)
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

  // The refresh token gives a new pair.
  const refreshed = await request.post(server.token_endpoint, {
    form: { grant_type: 'refresh_token', refresh_token: live.refresh_token, client_id: clientId },
  })
  expect(refreshed.status()).toBe(200)
  const renewed = (await refreshed.json()) as { access_token: string }
  expect((await toolsList(request, renewed.access_token)).status()).toBe(200)

  // Ajustes › «Apps conectadas» shows it, and «Desconectar» ends it.
  await page.goto('/ajustes')
  const apps = page.getByRole('region', { name: 'Apps conectadas' })
  await expect(apps.getByText('Cliente de prueba')).toBeVisible()
  await apps.getByRole('button', { name: /Desconectar/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Desconectar' }).click()
  await expect(apps.getByText('Cliente de prueba')).toHaveCount(0)
  expect((await toolsList(request, renewed.access_token)).status()).toBe(401)
})
