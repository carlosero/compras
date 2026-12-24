import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { Hono } from 'hono'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { ListSnapshot } from '../../shared/item'
import { TIME_ZONE_HEADER } from '../../shared/timezone'
import type { CreatedTokenResponse, TokensResponse } from '../../shared/tokens'
import type { AppEnv } from '../routes/auth'
import { jsonInit, makeTestApp, type TestApp, type TestAppOptions } from '../test-helpers'

interface ToolResult {
  content: { type: string; text?: string }[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/** An account with a personal token, and its session to look at the list through the API. */
async function account(test: TestApp, email: string) {
  const cookie = await test.register(email)
  const api = async <T>(method: string, path: string, body?: unknown) => {
    const res = await test.app.request(`/api${path}`, jsonInit(method, body, { cookie }))
    const answer = await res.text()
    return (answer ? JSON.parse(answer) : null) as T
  }
  const { token, id } = await api<CreatedTokenResponse>('POST', '/tokens', { name: 'Pruebas' })
  return {
    cookie,
    token,
    tokenId: id,
    api,
    list: () => api<ListSnapshot>('GET', '/list'),
  }
}

async function setup(options?: TestAppOptions) {
  const test = await makeTestApp(options)
  return { ...test, ana: await account(test, 'ana@example.com') }
}

/** A client of the MCP SDK talking to the app in memory, as Claude Code would. */
async function connect(
  app: Hono<AppEnv>,
  headers: Record<string, string>,
  era: 'legacy' | 'modern' = 'legacy',
) {
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: async (url, init) => {
      const target = new URL(String(url))
      const sent = new Headers(init?.headers)
      sent.set('host', target.host)
      return app.request(target.toString(), { ...init, headers: sent })
    },
    requestInit: { headers },
  })
  const client = new Client(
    { name: 'pruebas', version: '1.0.0' },
    era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : undefined,
  )
  await client.connect(transport)
  onTestFinished(() => client.close())
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as ToolResult
  return { client, call }
}

const text = (result: ToolResult) => result.content.map((block) => block.text ?? '').join('\n')

/** A raw request to /mcp, as curl would send it. */
function post(app: Hono<AppEnv>, headers: Record<string, string> = {}, body?: unknown) {
  return app.request('http://localhost/mcp', {
    method: 'POST',
    headers: {
      host: 'localhost',
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(
      body ?? {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'curl', version: '1' },
        },
      },
    ),
  })
}

describe('the MCP, with a client of the SDK', () => {
  it('lists its five tools, with the sections explained', async () => {
    const { app, ana } = await setup()
    const { client } = await connect(app, { 'x-api-key': ana.token })
    expect(client.getServerVersion()?.name).toBe('compras')
    // The tools never change: nothing to listen for.
    expect(client.getServerCapabilities()?.tools?.listChanged).toBe(false)
    const instructions = client.getInstructions() ?? ''
    for (const section of ['Produce', 'Dairy', 'Carnes', 'Pasillos']) {
      expect(instructions).toContain(section)
    }
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'add_items',
      'clear_list',
      'list_items',
      'mark_bought',
      'remove_items',
    ])
    for (const tool of tools) expect(tool.description?.length).toBeGreaterThan(40)
    expect(tools.find((tool) => tool.name === 'list_items')?.annotations?.readOnlyHint).toBe(true)
    expect(tools.find((tool) => tool.name === 'clear_list')?.annotations?.destructiveHint).toBe(
      true,
    )
  })

  it('adds with the section chosen by the list, and the app sees it', async () => {
    const { app, ana } = await setup()
    const { call } = await connect(app, { 'x-api-key': ana.token })
    const before = (await ana.list()).revision

    const added = await call('add_items', {
      items: [
        { name: '2 aguacates' },
        { name: 'huevos, café' },
        { name: 'Pechuga de pollo', quantity: '1 kg' },
      ],
    })
    expect(added.isError).toBeFalsy()
    expect(text(added)).toBe(
      [
        'Añadido: Aguacates · 2 (Produce)',
        'Añadido: Huevos (Dairy)',
        'Añadido: Café (Pasillos)',
        'Añadido: Pechuga de pollo · 1 kg (Carnes)',
      ].join('\n'),
    )
    expect(added.structuredContent?.results).toEqual([
      expect.objectContaining({
        name: 'Aguacates',
        quantity: '2',
        section: 'Produce',
        outcome: 'added',
      }),
      expect.objectContaining({ name: 'Huevos', section: 'Dairy' }),
      expect.objectContaining({ name: 'Café', section: 'Pasillos' }),
      expect.objectContaining({ name: 'Pechuga de pollo', section: 'Carnes' }),
    ])

    const list = await ana.list()
    expect(list.revision).toBe(before + 1)
    expect(list.items.map((item) => [item.name, item.quantity, item.section])).toEqual([
      ['Aguacates', '2', 'produce'],
      ['Huevos', '', 'dairy'],
      ['Café', '', 'aisles'],
      ['Pechuga de pollo', '1 kg', 'meat'],
    ])
  })

  it('does not repeat what is there, and adds again what was bought without saying so', async () => {
    const { app, ana } = await setup()
    const { call } = await connect(app, { 'x-api-key': ana.token })
    await call('add_items', { items: [{ name: 'Leche' }, { name: 'Pan' }] })
    await call('mark_bought', { items: ['pan'] })

    const again = await call('add_items', {
      items: [{ name: 'leches', quantity: '2' }, { name: 'Pan' }, { name: 'LECHE' }],
    })
    expect(text(again)).toBe(
      [
        'Ya estaba; cantidad actualizada: Leche · 2 (Dairy)',
        'Añadido: Pan (Pasillos)',
        'Ya estaba en la lista: Leche · 2 (Dairy)',
      ].join('\n'),
    )
    expect(again.structuredContent?.results).toEqual([
      expect.objectContaining({ name: 'Leche', outcome: 'updated' }),
      expect.objectContaining({ name: 'Pan', outcome: 'added' }),
      expect.objectContaining({ name: 'Leche', outcome: 'unchanged' }),
    ])
    expect(JSON.stringify(again.structuredContent)).not.toContain('bought')
    const list = await ana.list()
    expect(list.items).toHaveLength(2)
    expect(list.items.every((item) => item.boughtAt === null)).toBe(true)
  })

  it('takes the section by id or by label, and refuses one that does not exist', async () => {
    const { app, ana } = await setup()
    const { call } = await connect(app, { 'x-api-key': ana.token })
    const added = await call('add_items', {
      items: [
        { name: 'Tortillas', section: 'dairy' },
        { name: 'Hielo', section: 'CARNES' },
      ],
    })
    expect(text(added)).toBe('Añadido: Tortillas (Dairy)\nAñadido: Hielo (Carnes)')

    const refused = await call('add_items', { items: [{ name: 'Fresas', section: 'Frutas' }] })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toBe(
      '«Frutas» no es una sección. Usa Produce, Dairy, Carnes, Pasillos (o deja que la lista la elija).',
    )
    const tooLong = await call('add_items', { items: [{ name: 'x'.repeat(81), quantity: '1' }] })
    expect(tooLong.isError).toBe(true)
    expect(text(tooLong)).toBe('No se añadió nada: El nombre puede tener como mucho 80 caracteres.')
    expect((await ana.list()).items.map((item) => item.name)).toEqual(['Tortillas', 'Hielo'])
  })

  it('says what is missing, in total or by section, in the order of the store', async () => {
    const { app, ana } = await setup()
    const { call } = await connect(app, { 'x-api-key': ana.token })
    expect(text(await call('list_items'))).toBe('No falta nada: no hay nada pendiente.')

    await call('add_items', {
      items: [{ name: 'Pan' }, { name: 'Leche' }, { name: 'Cilantro' }, { name: '2 aguacates' }],
    })
    await call('mark_bought', { items: ['pan'] })

    const pending = await call('list_items')
    expect(text(pending)).toBe(
      [
        'Pendiente (3)',
        '',
        'Produce',
        '- Cilantro',
        '- Aguacates · 2',
        '',
        'Dairy',
        '- Leche',
      ].join('\n'),
    )
    expect(pending.structuredContent?.items).toEqual([
      expect.objectContaining({ name: 'Cilantro', section: 'Produce', bought: false }),
      expect.objectContaining({ name: 'Aguacates', quantity: '2' }),
      expect.objectContaining({ name: 'Leche', section: 'Dairy' }),
    ])

    expect(text(await call('list_items', { section: 'dairy' }))).toBe(
      'Pendiente en Dairy (1)\n- Leche',
    )
    expect(text(await call('list_items', { section: 'Pasillos' }))).toBe(
      'No falta nada: no hay nada pendiente en Pasillos.',
    )
    expect(text(await call('list_items', { status: 'bought' }))).toBe('Comprado (1)\n- Pan')
    expect(text(await call('list_items', { status: 'all', section: 'pasillos' }))).toBe(
      'No hay nada pendiente en Pasillos.\n\nComprado en Pasillos (1)\n- Pan',
    )
    const unknown = await call('list_items', { section: 'Lácteos' })
    expect(unknown.isError).toBe(true)
  })

  it('marks by name or id, and says what it did not find or could not choose', async () => {
    const { app, ana } = await setup()
    const { call } = await connect(app, { 'x-api-key': ana.token })
    await call('add_items', {
      items: [
        { name: 'Leche' },
        { name: 'Queso Oaxaca' },
        { name: 'Queso panela' },
        { name: 'Café' },
      ],
    })
    const cafe = (await ana.list()).items.find((item) => item.name === 'Café')
    await call('mark_bought', { items: [cafe?.id] })
    const revision = (await ana.list()).revision

    const marked = await call('mark_bought', {
      items: ['leches', 'café', 'queso', 'mantequilla'],
    })
    expect(text(marked)).toBe(
      [
        'Marcado como comprado: Leche',
        'Ya estaba comprado: Café',
        'No está en la lista: mantequilla',
        '«queso» coincide con varios y no se tocó: Queso Oaxaca, Queso panela',
      ].join('\n'),
    )
    expect(marked.structuredContent).toEqual({
      changed: ['Leche'],
      unchanged: ['Café'],
      notFound: ['mantequilla'],
      ambiguous: [{ name: 'queso', candidates: ['Queso Oaxaca', 'Queso panela'] }],
    })
    const after = await ana.list()
    expect(after.revision).toBe(revision + 1)
    expect(after.items.filter((item) => item.boughtAt).map((item) => item.name)).toEqual([
      'Leche',
      'Café',
    ])

    // Nothing to change: the revision stays.
    await call('mark_bought', { items: ['leche'] })
    expect((await ana.list()).revision).toBe(revision + 1)

    const back = await call('mark_bought', { items: ['Leche'], bought: false })
    expect(text(back)).toBe('De vuelta a pendiente: Leche')
  })

  it('removes what it is told, and only that', async () => {
    const { app, ana } = await setup()
    const { call } = await connect(app, { 'x-api-key': ana.token })
    await call('add_items', {
      items: [{ name: 'Cilantro fresco' }, { name: 'Queso Oaxaca' }, { name: 'Queso panela' }],
    })
    const removed = await call('remove_items', { items: ['cilantro', 'queso', 'ajo'] })
    expect(text(removed)).toBe(
      [
        'Quitado de la lista: Cilantro fresco',
        'No está en la lista: ajo',
        '«queso» coincide con varios y no se tocó: Queso Oaxaca, Queso panela',
      ].join('\n'),
    )
    expect((await ana.list()).items.map((item) => item.name)).toEqual([
      'Queso Oaxaca',
      'Queso panela',
    ])
  })

  it('takes away what is bought, or everything', async () => {
    const { app, ana } = await setup()
    const { call } = await connect(app, { 'x-api-key': ana.token })
    await call('add_items', { items: [{ name: 'Leche' }, { name: 'Pan' }, { name: 'Café' }] })
    expect(text(await call('clear_list', { scope: 'bought' }))).toBe('No había nada comprado.')
    await call('mark_bought', { items: ['pan'] })
    const bought = await call('clear_list', { scope: 'bought' })
    expect(text(bought)).toBe('Quitado lo comprado: 1 artículo.')
    expect(bought.structuredContent).toEqual({ removed: 1 })
    expect(text(await call('clear_list', { scope: 'all' }))).toBe(
      'Lista vaciada: se quitaron 2 artículos.',
    )
    expect(text(await call('clear_list', { scope: 'all' }))).toBe('La lista ya estaba vacía.')
  })

  it('serves the 2026 protocol too', async () => {
    const { app, ana } = await setup()
    const { call } = await connect(app, { 'x-api-key': ana.token }, 'modern')
    await call('add_items', { items: [{ name: 'Manzanas' }] })
    expect(text(await call('list_items'))).toBe('Pendiente (1)\n\nProduce\n- Manzanas')
  })

  it('works on the list of each token’s account, and nothing else', async () => {
    const test = await setup()
    const beto = await account(test, 'beto@example.com')
    const ana = await connect(test.app, { 'x-api-key': test.ana.token })
    const asBeto = await connect(test.app, { authorization: `Bearer ${beto.token}` })

    await ana.call('add_items', { items: [{ name: 'Leche' }] })
    const anaItem = (await test.ana.list()).items[0]
    expect(text(await asBeto.call('list_items'))).toBe('No falta nada: no hay nada pendiente.')
    expect(text(await asBeto.call('remove_items', { items: ['leche', anaItem?.id] }))).toContain(
      'No está en la lista: leche, ',
    )
    expect(text(await asBeto.call('mark_bought', { items: ['leche'] }))).toBe(
      'No está en la lista: leche',
    )
    await asBeto.call('clear_list', { scope: 'all' })
    expect((await test.ana.list()).items.map((item) => [item.name, item.boughtAt])).toEqual([
      ['Leche', null],
    ])
  })

  it('notes when each token was last used', async () => {
    const { app, ana, clock } = await setup()
    await connect(app, { 'x-api-key': ana.token })
    const tokens = await ana.api<TokensResponse>('GET', '/tokens')
    expect(tokens.tokens[0]?.lastUsedAt).toBe(new Date(clock.now).toISOString())
  })
})

describe('the purchases of mark_bought', () => {
  const HOUR = 60 * 60_000

  /** What Claude bought, with the day it counts in. */
  async function purchases({ sql }: TestApp) {
    const rows = await sql.query<{ name: string; bought_at: Date | string; day: string }>(
      `SELECT name, bought_at, to_char(bought_on, 'YYYY-MM-DD') AS day
       FROM purchases ORDER BY id`,
    )
    return rows.map((row) => [row.name, new Date(row.bought_at).toISOString(), row.day])
  }

  it('keeps each one once, on the day of the time zone the app said', async () => {
    // The last night of November in New York.
    const test = await setup({ start: Date.parse('2026-12-01T02:30:00.000Z') })
    await test.app.request('/api/list', {
      headers: { cookie: test.ana.cookie, [TIME_ZONE_HEADER]: 'America/New_York' },
    })
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    await call('add_items', { items: [{ name: 'Leche' }, { name: 'Pan' }, { name: 'Café' }] })
    expect(await purchases(test)).toEqual([])

    // Named twice, bought once.
    const marked = await call('mark_bought', { items: ['leche', 'pan', 'Leche'] })
    expect(text(marked)).toBe('Marcado como comprado: Leche, Pan')
    expect(marked.structuredContent).toEqual({
      changed: ['Leche', 'Pan'],
      unchanged: [],
      notFound: [],
      ambiguous: [],
    })
    const bought = [
      ['Leche', '2026-12-01T02:30:00.000Z', '2026-11-30'],
      ['Pan', '2026-12-01T02:30:00.000Z', '2026-11-30'],
    ]
    expect(await purchases(test)).toEqual(bought)

    test.clock.now += HOUR
    const again = await call('mark_bought', { items: ['leche'] })
    expect(text(again)).toBe('Ya estaba comprado: Leche')
    expect(await purchases(test)).toEqual(bought)
  })

  it('takes one back before 12 hours, and keeps it after', async () => {
    const test = await setup()
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    await call('add_items', { items: [{ name: 'Leche' }, { name: 'Pan' }] })
    await call('mark_bought', { items: ['leche', 'pan'] })
    const [, pan] = await purchases(test)

    test.clock.now += 12 * HOUR - 1_000
    const back = await call('mark_bought', { items: ['leche'], bought: false })
    expect(text(back)).toBe('De vuelta a pendiente: Leche')
    expect(back.structuredContent).toEqual({
      changed: ['Leche'],
      unchanged: [],
      notFound: [],
      ambiguous: [],
    })
    expect(await purchases(test)).toEqual([pan])

    test.clock.now += 1_000
    const later = await call('mark_bought', { items: ['pan'], bought: false })
    expect(text(later)).toBe('De vuelta a pendiente: Pan')
    expect(await purchases(test)).toEqual([pan])
  })

  it('keeps them when Claude removes the items or empties the list', async () => {
    const test = await setup()
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    await call('add_items', { items: [{ name: 'Leche' }, { name: 'Pan' }, { name: 'Café' }] })
    await call('mark_bought', { items: ['leche', 'pan', 'café'] })
    const all = await purchases(test)
    expect(all).toHaveLength(3)

    await call('remove_items', { items: ['leche'] })
    await call('clear_list', { scope: 'bought' })
    await call('clear_list', { scope: 'all' })
    expect(await purchases(test)).toEqual(all)
  })
})

describe('who can talk to /mcp', () => {
  const METADATA = 'resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource"'

  it('says 401 with where the OAuth is, without a credential', async () => {
    const { app, ana } = await setup()
    const attempts: Record<string, string>[] = [
      {},
      { cookie: ana.cookie },
      { authorization: 'Basic YW5hOmNsYXZl' },
    ]
    for (const headers of attempts) {
      const res = await post(app, headers)
      expect(res.status).toBe(401)
      expect(res.headers.get('www-authenticate')).toBe(`Bearer ${METADATA}`)
      expect(await res.json()).toMatchObject({ code: 'unauthorized' })
    }
  })

  it('says 401 to a made-up, malformed or revoked token', async () => {
    const { app, ana } = await setup()
    const invented = `cpat_${'A'.repeat(43)}`
    expect((await post(app, { 'x-api-key': ana.token })).status).toBe(200)
    await ana.api('DELETE', `/tokens/${ana.tokenId}`)
    for (const token of [invented, 'hola', `${ana.token}x`, ana.token]) {
      const ways: Record<string, string>[] = [
        { 'x-api-key': token },
        { authorization: `Bearer ${token}` },
      ]
      for (const headers of ways) {
        const res = await post(app, headers)
        expect(res.status).toBe(401)
        expect(res.headers.get('www-authenticate')).toBe(
          `Bearer error="invalid_token", ${METADATA}`,
        )
      }
    }
  })

  it('lets x-api-key win over a bearer the client put there', async () => {
    const { app, ana } = await setup()
    const res = await post(app, { 'x-api-key': ana.token, authorization: 'Bearer de-claude' })
    expect(res.status).toBe(200)
    expect(
      (await post(app, { 'x-api-key': 'cpat_nada', authorization: `Bearer ${ana.token}` })).status,
    ).toBe(401)
  })

  it('answers only POST', async () => {
    const { app, ana } = await setup()
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const res = await app.request('http://localhost/mcp', {
        method,
        headers: { host: 'localhost', 'x-api-key': ana.token },
      })
      expect(res.status).toBe(405)
      expect(res.headers.get('allow')).toBe('POST')
    }
  })

  it('answers only at its own address and at localhost (DNS rebinding)', async () => {
    const { app, ana } = await setup({ env: { APP_URL: 'https://compras.example.com' } })
    const headers = { 'x-api-key': ana.token }
    expect((await post(app, { ...headers, host: 'compras.example.com' })).status).toBe(200)
    expect((await post(app, { ...headers, host: 'localhost:5173' })).status).toBe(200)
    const evil = await post(app, { ...headers, host: 'evil.example.com' })
    expect(evil.status).toBe(403)
    const res = await post(app, { host: 'compras.example.com' })
    expect(res.headers.get('www-authenticate')).toBe(
      'Bearer resource_metadata="https://compras.example.com/.well-known/oauth-protected-resource"',
    )
  })

  it('turns down subscriptions/listen in the 2026 protocol: nothing is ever published', async () => {
    const { app, ana } = await setup()
    const { client } = await connect(app, { 'x-api-key': ana.token }, 'modern')
    await expect(client.listen({ toolsListChanged: true })).rejects.toThrow()
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(5)
  })

  it('answers 429 to the refused credentials of an IP after 60 in 10 minutes, never to valid ones', async () => {
    const { app, ana, clock } = await setup()
    const from = (ip: string, token: string) =>
      post(app, { 'cf-connecting-ip': ip, 'x-api-key': token })
    const invented = `cpat_${'B'.repeat(43)}`
    for (let i = 0; i < 60; i++) expect((await from('203.0.113.7', invented)).status).toBe(401)

    const blocked = await from('203.0.113.7', invented)
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toBe('600')
    expect(await blocked.json()).toMatchObject({ code: 'too_many_requests' })
    // A valid token always gets in: Claude's apps share their IPs, and a block
    // would lock out everyone behind one.
    expect((await from('203.0.113.7', ana.token)).status).toBe(200)
    expect((await from('198.51.100.4', invented)).status).toBe(401)
    // Without a credential there is nothing to refuse: it still learns where the OAuth is.
    expect((await post(app, { 'cf-connecting-ip': '203.0.113.7' })).status).toBe(401)

    clock.now += 10 * 60_000
    expect((await from('203.0.113.7', invented)).status).toBe(401)
  })

  it('lets each account make 60 requests at once, then one per second', async () => {
    const { app, ana, clock } = await setup()
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
    for (let i = 0; i < 60; i++) {
      expect((await post(app, { 'x-api-key': ana.token }, ping)).status).not.toBe(429)
    }
    const limited = await post(app, { 'x-api-key': ana.token }, ping)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('1')
    expect(await limited.json()).toMatchObject({ code: 'too_many_requests' })

    clock.now += 1_000
    expect((await post(app, { 'x-api-key': ana.token }, ping)).status).not.toBe(429)
  })
})
