import { randomUUID } from 'node:crypto'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { Hono } from 'hono'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { ListSnapshot } from '../../shared/item'
import { itemKey } from '../../shared/text'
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
  it('lists its six tools, with the sections explained', async () => {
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
      'purchase_history',
      'remove_items',
    ])
    for (const tool of tools) expect(tool.description?.length).toBeGreaterThan(40)
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint)
    expect(readOnly.map((tool) => tool.name).sort()).toEqual(['list_items', 'purchase_history'])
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
      added: [],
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
      added: [],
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
      added: [],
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

describe('mark_bought with something that was not in the list', () => {
  const EMPTY = { changed: [], added: [], unchanged: [], notFound: [], ambiguous: [] }
  const HOW =
    'Cada texto es un solo artículo, sin comas y con su nombre, no solo la cantidad: repítelo con la cantidad delante, como en «1 kg de arroz».'

  async function bought({ sql }: TestApp) {
    const rows = await sql.query<{ email: string; name: string; quantity: string }>(
      `SELECT u.email, p.name, p.quantity
       FROM purchases p JOIN lists l ON l.id = p.list_id JOIN users u ON u.id = l.user_id
       ORDER BY p.id`,
    )
    return rows.map((row) => [row.email, row.name, row.quantity])
  }

  it('touches nothing without the option, and says so', async () => {
    const test = await setup()
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    for (const args of [{}, { addMissing: false }, { addMissing: true, bought: false }]) {
      const marked = await call('mark_bought', { items: ['2 cafés'], ...args })
      expect(marked.isError).toBeFalsy()
      expect(text(marked)).toBe('No está en la lista: 2 cafés')
      expect(marked.structuredContent).toEqual({ ...EMPTY, notFound: ['2 cafés'] })
    }
    expect((await test.ana.list()).items).toEqual([])
    expect(await bought(test)).toEqual([])
  })

  it('adds it already bought with the option, once, and says each thing it did', async () => {
    const test = await setup()
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    await call('add_items', {
      items: [{ name: 'Leche' }, { name: 'Queso Oaxaca' }, { name: 'Queso panela' }],
    })
    const alone = await call('mark_bought', { items: ['café'], addMissing: true })
    expect(text(alone)).toBe('Apuntado como comprado (no estaba en la lista): Café')
    expect(alone.structuredContent).toEqual({ ...EMPTY, added: ['Café'] })

    const args = {
      items: ['leches', '2 panes', 'arroz', 'PANES', 'café', 'queso', '¿?'],
      addMissing: true,
    }
    const marked = await call('mark_bought', args)
    expect(marked.isError).toBeFalsy()
    expect(text(marked)).toBe(
      [
        'Marcado como comprado: Leche',
        'Apuntado como comprado (no estaba en la lista): Panes, Arroz',
        'Ya estaba comprado: Café',
        `No se marcó ni se apuntó: «¿?». ${HOW}`,
        '«queso» coincide con varios y no se tocó: Queso Oaxaca, Queso panela',
      ].join('\n'),
    )
    expect(marked.structuredContent).toEqual({
      changed: ['Leche'],
      added: ['Panes', 'Arroz'],
      unchanged: ['Café'],
      notFound: ['¿?'],
      ambiguous: [{ name: 'queso', candidates: ['Queso Oaxaca', 'Queso panela'] }],
    })
    const kept = [
      ['ana@example.com', 'Café', ''],
      ['ana@example.com', 'Leche', ''],
      ['ana@example.com', 'Panes', '2'],
      ['ana@example.com', 'Arroz', ''],
    ]
    expect(await bought(test)).toEqual(kept)
    expect(text(await call('list_items', { status: 'bought' }))).toBe(
      'Comprado (4)\n- Leche\n- Café\n- Panes · 2\n- Arroz',
    )

    // A retry finds it bought.
    const again = await call('mark_bought', args)
    expect(again.structuredContent).toMatchObject({
      changed: [],
      added: [],
      unchanged: ['Leche', 'Panes', 'Arroz', 'Café'],
    })
    expect(await bought(test)).toEqual(kept)
  })

  it('says why it did not add a text, and how to repeat it', async () => {
    const test = await setup()
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    await call('add_items', { items: [{ name: 'Leche 2%' }] })
    const one = await call('mark_bought', { items: ['arroz, 1 kg'], addMissing: true })
    expect(one.isError).toBeFalsy()
    expect(text(one)).toBe(`No se marcó ni se apuntó: «arroz, 1 kg». ${HOW}`)
    expect(one.structuredContent).toEqual({ ...EMPTY, notFound: ['arroz, 1 kg'] })

    // As data and as text, each one whole.
    const refs = ['café, 2', 'una docena']
    const some = await call('mark_bought', { items: ['pan', ...refs], addMissing: true })
    expect(text(some)).toBe(
      `Apuntado como comprado (no estaba en la lista): Pan\nNo se marcó ni se apuntó: «café, 2», «una docena». ${HOW}`,
    )
    expect(some.structuredContent).toEqual({ ...EMPTY, added: ['Pan'], notFound: refs })
    expect(await bought(test)).toEqual([['ana@example.com', 'Pan', '']])

    // Repeated as it says, it works.
    const again = await call('mark_bought', { items: ['1 kg de arroz'], addMissing: true })
    expect(again.structuredContent).toEqual({ ...EMPTY, added: ['Arroz'] })
  })

  it('tells what was just bought from what was bought another time', async () => {
    const HOUR = 60 * 60_000
    const test = await setup()
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    const buy = (...items: string[]) => call('mark_bought', { items, addMissing: true })
    const EARLIER =
      'Ya estaba comprado de otra vez, hace más de 12 horas (si es otra compra, añádelo con add_items y vuelve a marcarlo)'
    await buy('café', 'té')

    test.clock.now += 12 * HOUR - 1_000
    expect(text(await buy('café'))).toBe('Ya estaba comprado: Café')
    // From when it can no longer be corrected.
    test.clock.now += 1_000
    expect(text(await buy('café'))).toBe(`${EARLIER}: Café`)

    test.clock.now += 7 * 24 * HOUR
    await buy('pan')
    const mixed = await buy('café', 'pan', 'té')
    expect(text(mixed)).toBe(`Ya estaba comprado: Pan\n${EARLIER}: Café, Té`)
    expect(mixed.structuredContent).toEqual({ ...EMPTY, unchanged: ['Café', 'Pan', 'Té'] })
    // Without the option too.
    expect(text(await call('mark_bought', { items: ['café'] }))).toBe(`${EARLIER}: Café`)
    expect(await bought(test)).toHaveLength(3)

    // Done as it says, it counts as another one.
    await call('add_items', { items: [{ name: 'Café' }] })
    expect(text(await buy('café'))).toBe('Marcado como comprado: Café')
    expect(await bought(test)).toHaveLength(4)
    expect(text(await buy('café'))).toBe('Ya estaba comprado: Café')

    // What is pending has no other time.
    await call('mark_bought', { items: ['pan'], bought: false })
    expect(text(await call('mark_bought', { items: ['pan'], bought: false }))).toBe(
      'Ya estaba pendiente: Pan',
    )
  })

  it('marks and adds nothing when the list is full', async () => {
    const test = await setup()
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    for (let from = 0; from < 500; from += 50) {
      await call('add_items', {
        items: Array.from({ length: 50 }, (_, i) => ({ name: `Cosa ${from + i}` })),
      })
    }
    const before = await test.ana.list()
    expect(before.items).toHaveLength(500)
    const marked = await call('mark_bought', { items: ['cosa 7', 'café'], addMissing: true })
    expect(marked.isError).toBe(true)
    expect(text(marked)).toBe(
      'La lista no puede pasar de 500 artículos: no se marcó ni se apuntó nada. Quita lo comprado para hacer sitio.',
    )
    expect(await test.ana.list()).toEqual(before)
    expect(await bought(test)).toEqual([])
  })

  it('adds it to the account of the token, and only there', async () => {
    const test = await setup()
    const beto = await account(test, 'beto@example.com')
    const ana = await connect(test.app, { 'x-api-key': test.ana.token })
    const asBeto = await connect(test.app, { 'x-api-key': beto.token })
    await ana.call('add_items', { items: [{ name: 'Café' }] })
    const marked = await asBeto.call('mark_bought', { items: ['café'], addMissing: true })
    expect(marked.structuredContent).toEqual({ ...EMPTY, added: ['Café'] })
    expect((await test.ana.list()).items.map((item) => item.boughtAt)).toEqual([null])
    expect(await bought(test)).toEqual([['beto@example.com', 'Café', '']])
  })

  it('tells the model when to use the option', async () => {
    const { app, ana } = await setup()
    const { client } = await connect(app, { 'x-api-key': ana.token })
    const { tools } = await client.listTools()
    const tool = tools.find((candidate) => candidate.name === 'mark_bought')
    expect(tool?.description).toContain('addMissing')
    expect(tool?.description).toContain('pregunta antes')
    expect(tool?.description).toContain('add_items')
    expect(tool?.inputSchema.required).toEqual(['items'])
    const properties = JSON.stringify(tool?.inputSchema.properties)
    expect(properties).toContain('Un artículo por texto')
    expect(properties).toContain('«leche» marca «Leche de almendra»')
    expect(properties).toContain('sin comas ni aclaraciones')
    expect(properties).toContain('«1 kg de arroz»')
  })
})

describe('purchase_history', () => {
  const TODAY = '2026-12-23T12:00:00Z'
  const CONTEXT = 'Hoy es 23 de diciembre de 2026; el historial empieza en octubre de 2026.'
  const EVERY =
    'Cada cuánto es el promedio entre las compras de los últimos 12 meses; hace falta haberlo comprado en 3 días distintos.'

  /** A purchase as it is in the table, at noon in UTC of its day. */
  async function buy({ sql }: TestApp, email: string, name: string, day: string, quantity = '') {
    await sql.query(
      `INSERT INTO purchases
         (list_id, item_id, name, name_key, quantity, section, bought_at, bought_on, marked_at)
       SELECT l.id, $2, $3, $4, $5, 'aisles', $6, $7, $6
       FROM lists l JOIN users u ON u.id = l.user_id WHERE u.email = $1`,
      [email, randomUUID(), name, itemKey(name), quantity, `${day}T12:00:00Z`, day],
    )
  }

  /** Ana's history: [name, day, quantity?]. */
  async function withHistory(
    bought: [name: string, day: string, quantity?: string][],
    start = TODAY,
  ) {
    const test = await setup({ start: Date.parse(start) })
    for (const [name, day, quantity] of bought) {
      await buy(test, 'ana@example.com', name, day, quantity)
    }
    const { call } = await connect(test.app, { 'x-api-key': test.ana.token })
    const ask = (args: Record<string, unknown> = {}) => call('purchase_history', args)
    return { ...test, call, ask }
  }

  const SOME: [string, string, string?][] = [
    ['Café', '2026-10-31'],
    ['Pan', '2026-11-01'],
    ['Café', '2026-11-15', '2'],
    ['Café molido', '2026-12-01', '500 g'],
    ['Pan', '2026-12-20'],
    ['Café', '2026-12-20'],
    ['Pan', '2026-12-22'],
  ]

  const names = (result: ToolResult) =>
    (result.structuredContent as { products: { name: string }[] }).products.map(
      (product) => product.name,
    )

  it('says the most bought this month without being told which', async () => {
    const { ask } = await withHistory(SOME)
    const answer = await ask()
    expect(answer.isError).toBeFalsy()
    expect(text(answer)).toBe(
      [
        'Lo más comprado en diciembre de 2026 (el mes en curso). Productos: 3; veces en total: 4 (son veces que se compraron, no unidades).',
        '',
        '- Pan (Pasillos): 2 veces, la última el 22 de diciembre de 2026; cada 26 días',
        '- Café (Pasillos): 1 vez, el 20 de diciembre de 2026; cada 25 días',
        '- Café molido (Pasillos): 1 vez, el 1 de diciembre de 2026; todavía sin promedio',
        '',
        EVERY,
        CONTEXT,
      ].join('\n'),
    )
    expect(answer.structuredContent).toEqual({
      today: '2026-12-23',
      from: '2026-12-01',
      to: '2026-12-31',
      historyStart: '2026-10',
      times: 4,
      products: [
        {
          name: 'Pan',
          section: 'Pasillos',
          times: 2,
          lastBoughtOn: '2026-12-22',
          everyDays: 26,
        },
        {
          name: 'Café',
          section: 'Pasillos',
          times: 1,
          lastBoughtOn: '2026-12-20',
          everyDays: 25,
        },
        {
          name: 'Café molido',
          section: 'Pasillos',
          times: 1,
          lastBoughtOn: '2026-12-01',
          everyDays: null,
        },
      ],
      moreProducts: 0,
    })
  })

  it('takes this month from the time zone of the list', async () => {
    // Already December in UTC, still the last night of November in New York.
    const test = await withHistory(SOME, '2026-12-01T03:00:00Z')
    expect((await test.ask()).structuredContent).toMatchObject({ today: '2026-12-01', times: 4 })
    await test.app.request('/api/list', {
      headers: { cookie: test.ana.cookie, [TIME_ZONE_HEADER]: 'America/New_York' },
    })
    const answer = await test.ask()
    expect(text(answer)).toContain('Lo más comprado en noviembre de 2026 (el mes en curso).')
    expect(text(answer)).toContain('Hoy es 30 de noviembre de 2026;')
    expect(answer.structuredContent).toMatchObject({
      today: '2026-11-30',
      from: '2026-11-01',
      to: '2026-11-30',
      times: 2,
    })
  })

  it('takes a month, or the days from one to another, both included', async () => {
    const { ask } = await withHistory(SOME)
    const month = await ask({ month: '2026-11' })
    expect(text(month)).toContain('Lo más comprado en noviembre de 2026. Productos: 2;')
    expect(month.structuredContent).toMatchObject({ from: '2026-11-01', to: '2026-11-30' })
    expect(names(month)).toEqual(['Café', 'Pan'])

    const range = await ask({ from: '2026-10-31', to: '2026-11-01' })
    expect(text(range)).toContain('comprado del 31 de octubre de 2026 al 1 de noviembre de 2026.')
    expect(names(range)).toEqual(['Pan', 'Café'])

    const day = await ask({ from: '2026-12-20', to: '2026-12-20' })
    expect(text(day)).toContain('Lo más comprado el 20 de diciembre de 2026.')
    expect(day.structuredContent).toMatchObject({ times: 2 })
  })

  it('goes until today without «to», and from the first purchase without «from»', async () => {
    const { ask } = await withHistory([...SOME, ['Té', '2026-12-24']])
    const since = await ask({ from: '2026-12-20' })
    expect(text(since)).toContain('del 20 de diciembre de 2026 al 23 de diciembre de 2026 (hoy).')
    expect(since.structuredContent).toMatchObject({
      from: '2026-12-20',
      to: '2026-12-23',
      times: 3,
    })

    const until = await ask({ to: '2026-11-15' })
    expect(text(until)).toContain('Lo más comprado hasta el 15 de noviembre de 2026.')
    expect(until.structuredContent).toMatchObject({ from: null, to: '2026-11-15', times: 3 })

    // An end after today is today…
    const late = await ask({ from: '2026-12-20', to: '2027-02-01' })
    expect(late.structuredContent).toMatchObject({ to: '2026-12-23', times: 3 })
    // …but this month is whole: after a trip, a purchase can be on the day after.
    expect((await ask({ month: '2026-12' })).structuredContent).toMatchObject({ times: 5 })
  })

  it('refuses the periods that make no sense', async () => {
    const { ask } = await withHistory(SOME)
    for (const args of [
      { month: '2026-11', from: '2026-11-01' },
      { month: '2026-11', to: '2026-11-30', search: ['café'] },
    ]) {
      const answer = await ask(args)
      expect(answer.isError).toBe(true)
      expect(text(answer)).toBe('Usa «month», o bien «from» y «to», pero no todo a la vez.')
    }
    const reversed = await ask({ from: '2026-12-10', to: '2026-12-01' })
    expect(reversed.isError).toBe(true)
    expect(text(reversed)).toBe('«from» (2026-12-10) no puede ir después de «to» (2026-12-01).')

    const noDay = await ask({ from: '2026-02-30' })
    expect(noDay.isError).toBe(true)
    expect(text(noDay)).toContain('El día no es válido: escríbelo como AAAA-MM-DD')
    const noMonth = await ask({ month: 'noviembre' })
    expect(noMonth.isError).toBe(true)
    expect(text(noMonth)).toContain('El mes no es válido: escríbelo como AAAA-MM')

    const noWords = await ask({ search: ['¿?', ' '] })
    expect(noWords.isError).toBe(true)
    expect(text(noWords)).toBe('Falta qué buscar: escribe el nombre del producto.')
    expect((await ask({ search: [] })).isError).toBe(true)
    expect((await ask({ search: Array(11).fill('café') })).isError).toBe(true)
  })

  it('says that nothing was bought, without it being an error', async () => {
    const { ask } = await withHistory(SOME)
    const before = await ask({ month: '2026-09' })
    expect(before.isError).toBeFalsy()
    expect(text(before)).toBe(`No hay compras en septiembre de 2026.\n${CONTEXT}`)
    expect(before.structuredContent).toMatchObject({ times: 0, products: [], moreProducts: 0 })
    expect(text(await ask({ to: '2026-09-30' }))).toBe(
      `No hay compras hasta el 30 de septiembre de 2026.\n${CONTEXT}`,
    )
    expect(text(await ask({ month: '2027-01' }))).toBe(
      `No hay compras en enero de 2027: ese periodo todavía no ha llegado.\n${CONTEXT}`,
    )
    expect(text(await ask({ from: '2027-01-05' }))).toBe(
      `No hay compras a partir del 5 de enero de 2027: ese periodo todavía no ha llegado.\n${CONTEXT}`,
    )

    const { ask: askEmpty } = await withHistory([])
    const none =
      'Hoy es 23 de diciembre de 2026; todavía no hay ninguna compra en el historial, que se llena al marcar artículos como comprados.'
    expect(text(await askEmpty())).toBe(
      `No hay compras en diciembre de 2026 (el mes en curso).\n${none}`,
    )
    const search = await askEmpty({ search: ['café'] })
    expect(search.isError).toBeFalsy()
    expect(text(search)).toBe(`No hay ninguna compra de «café» en el historial.\n${none}`)
    expect(search.structuredContent).toMatchObject({ historyStart: null, detail: { months: [] } })
  })

  it('brings 30 products at most, and says how many are left out', async () => {
    const bought = Array.from({ length: 30 }, (_, i): [string, string] => [
      `Cosa ${i}`,
      '2026-12-10',
    ])
    const test = await withHistory(bought)
    const all = await test.ask()
    expect(names(all)).toHaveLength(30)
    expect(text(all)).not.toContain('fuera')

    await buy(test, 'ana@example.com', 'Cosa 30', '2026-12-10')
    const one = await test.ask()
    expect(text(one)).toContain(
      '\nQueda fuera 1 producto: para ver más, pide un periodo más corto o busca el producto con «search».\n',
    )
    expect(text(one)).toContain('Productos: 31; veces en total: 31')
    expect(names(one)).toHaveLength(30)
    expect(one.structuredContent).toMatchObject({ times: 31, moreProducts: 1 })

    await buy(test, 'ana@example.com', 'Cosa 31', '2026-12-10')
    const search = await test.ask({ search: ['cosas'] })
    expect(text(search)).toContain('Quedan fuera 2 productos: para verlos, busca un texto más')
    expect(names(search)).toHaveLength(30)
  })

  it('gives the detail of a product, with what it added up and how often', async () => {
    const { ask } = await withHistory(SOME)
    const answer = await ask({ search: ['CAFES'] })
    expect(text(answer)).toBe(
      [
        '«CAFES» en todo el historial: 2 productos, cada uno aparte (son veces que se compraron, no unidades).',
        '',
        '- Café (Pasillos): 3 veces, la última el 20 de diciembre de 2026; cada 25 días',
        '- Café molido (Pasillos): 1 vez, el 1 de diciembre de 2026; todavía sin promedio',
        '',
        'Todos juntos: 4 veces, la última el 20 de diciembre de 2026; alguno de los que llevan «CAFES», cada 17 días.',
        EVERY,
        '',
        'Veces por mes, todos juntos (como mucho, los últimos 12 meses):',
        '- Octubre 2026: 1',
        '- Noviembre 2026: 1',
        '- Diciembre 2026: 2',
        '',
        'Compras, de la más reciente a la más antigua:',
        '- 20 de diciembre de 2026: Café',
        '- 1 de diciembre de 2026: Café molido · 500 g',
        '- 15 de noviembre de 2026: Café · 2',
        '- 31 de octubre de 2026: Café',
        '',
        CONTEXT,
      ].join('\n'),
    )
    expect(answer.structuredContent).toMatchObject({
      from: null,
      to: null,
      times: 4,
      products: [
        { name: 'Café', section: 'Pasillos', times: 3 },
        { name: 'Café molido', section: 'Pasillos', times: 1 },
      ],
      detail: {
        everyDays: 17,
        lastBoughtOn: '2026-12-20',
        months: [
          { month: '2026-10', times: 1 },
          { month: '2026-11', times: 1 },
          { month: '2026-12', times: 2 },
        ],
        morePurchases: 0,
      },
    })
    const detail = answer.structuredContent?.detail as { purchases: unknown[] }
    expect(detail.purchases[1]).toEqual({
      name: 'Café molido',
      quantity: '500 g',
      boughtOn: '2026-12-01',
    })
  })

  it('shows 12 months at most, with the empty ones', async () => {
    const { ask } = await withHistory([
      ['Arroz', '2024-05-02'],
      ['Arroz', '2026-02-02'],
    ])
    const answer = await ask({ search: ['arroz'] })
    const { detail } = answer.structuredContent as { detail: { months: { month: string }[] } }
    const { months } = detail
    expect(months).toHaveLength(12)
    expect(months.slice(0, 2)).toEqual([
      { month: '2026-01', times: 0 },
      { month: '2026-02', times: 1 },
    ])
    expect(answer.structuredContent).toMatchObject({ times: 2 })
  })

  it('adds up several texts, each purchase once', async () => {
    const { ask } = await withHistory([...SOME, ['Coffee beans', '2026-12-21']])
    const answer = await ask({ search: ['café', 'coffee', 'molido', 'café', '!'] })
    expect(text(answer)).toContain('«café» o «coffee» o «molido» en todo el historial: 3 productos')
    expect(text(answer)).toContain('\nTodos juntos: 5 veces, la última el 21 de diciembre de 2026;')
    expect(names(answer)).toEqual(['Café', 'Coffee beans', 'Café molido'])
  })

  it('has no average with fewer than three days', async () => {
    const { ask } = await withHistory([
      ['Arroz', '2026-10-02'],
      ['Arroz', '2026-12-02'],
      ['Arroz', '2026-12-02'],
    ])
    const answer = await ask({ search: ['arroz'] })
    expect(text(answer)).toContain('Nombre en el historial: Arroz (3 veces).')
    expect(text(answer)).toContain(
      'Cada cuánto: todavía no hay un promedio (hacen falta compras en 3 días distintos de los últimos 12 meses).',
    )
    expect(answer.structuredContent).toMatchObject({ times: 3, detail: { everyDays: null } })
  })

  // Butter (every 30 days) and peanut butter (every 10): different things with a word in common.
  const on = (name: string, days: string) =>
    days.split(' ').map((day): [string, string] => [name, `2026-${day}`])
  const BUTTERS = [
    ...on('Mantequilla', '10-01 10-31 11-30'),
    ...on('Mantequilla de maní', '10-02 10-12 10-22 11-01 11-11 11-21 12-01 12-11 12-21'),
  ]
  const BUTTER_LINES = [
    '- Mantequilla de maní (Pasillos): 9 veces, la última el 21 de diciembre de 2026; cada 10 días',
    '- Mantequilla (Pasillos): 3 veces, la última el 30 de noviembre de 2026; cada 30 días',
  ]
  const BUTTERS_TOGETHER =
    'Todos juntos: 12 veces, la última el 21 de diciembre de 2026; alguno de los que llevan «mantequilla», cada 7 días.'

  it('does not mix different products with a word in common', async () => {
    const { ask } = await withHistory(BUTTERS)
    const answer = await ask({ search: ['mantequilla'] })
    expect(text(answer)).toContain(
      [
        '«mantequilla» en todo el historial: 2 productos, cada uno aparte (son veces que se compraron, no unidades).',
        '',
        ...BUTTER_LINES,
        '',
        BUTTERS_TOGETHER,
        EVERY,
        '',
        'Veces por mes, todos juntos (como mucho, los últimos 12 meses):',
      ].join('\n'),
    )
    // Nothing that reads as if it were of only one of them.
    expect(text(answer)).not.toMatch(/^(Última vez|Cada cuánto:)/m)
    expect(answer.structuredContent).toMatchObject({
      times: 12,
      products: [
        { name: 'Mantequilla de maní', times: 9, lastBoughtOn: '2026-12-21', everyDays: 10 },
        { name: 'Mantequilla', times: 3, lastBoughtOn: '2026-11-30', everyDays: 30 },
      ],
      detail: { everyDays: 7, lastBoughtOn: '2026-12-21' },
    })
  })

  it('gives each name found when none was bought in the period', async () => {
    const { ask } = await withHistory(BUTTERS)
    const answer = await ask({ search: ['mantequilla'], month: '2026-09' })
    expect(text(answer)).toBe(
      [
        'No hay compras de «mantequilla» en septiembre de 2026.',
        'En todo el historial sí, 2 productos:',
        '',
        ...BUTTER_LINES,
        '',
        BUTTERS_TOGETHER,
        EVERY,
        CONTEXT,
      ].join('\n'),
    )
    expect(answer.structuredContent).toMatchObject({
      times: 0,
      products: [],
      detail: {
        everyDays: 7,
        lastBoughtOn: null,
        allTime: {
          times: 12,
          lastBoughtOn: '2026-12-21',
          products: [
            {
              name: 'Mantequilla de maní',
              section: 'Pasillos',
              times: 9,
              lastBoughtOn: '2026-12-21',
              everyDays: 10,
            },
            {
              name: 'Mantequilla',
              section: 'Pasillos',
              times: 3,
              lastBoughtOn: '2026-11-30',
              everyDays: 30,
            },
          ],
          moreProducts: 0,
        },
      },
    })

    // Here too, what does not fit is said.
    const many = await withHistory(
      Array.from({ length: 31 }, (_, i): [string, string] => [`Cosa ${i}`, '2026-10-10']),
    )
    const cut = await many.ask({ search: ['cosa'], month: '2026-11' })
    expect(text(cut)).toContain('En todo el historial sí, 31 productos:')
    expect(text(cut)).toContain(
      '\nQueda fuera 1 producto: para verlos, busca un texto más concreto.',
    )
    expect(cut.structuredContent).toMatchObject({ detail: { allTime: { moreProducts: 1 } } })
  })

  it('keeps to the period asked for, with the average of the year', async () => {
    const { ask } = await withHistory(SOME)
    const month = await ask({ search: ['café'], month: '2026-11' })
    expect(text(month)).toBe(
      [
        '«café» en noviembre de 2026: 1 vez (son veces que se compró, no unidades).',
        'Nombre en el historial: Café (1 vez).',
        'Última vez en ese periodo: 15 de noviembre de 2026.',
        // Of the only one that was bought in it, not mixed with Café molido.
        'Cada cuánto: cada 25 días en promedio, entre las compras de los últimos 12 meses.',
        '',
        'Compras, de la más reciente a la más antigua:',
        '- 15 de noviembre de 2026: Café · 2',
        '',
        CONTEXT,
      ].join('\n'),
    )
    expect(month.structuredContent).toMatchObject({ detail: { everyDays: 25 } })
    const range = await ask({ search: ['café'], from: '2026-11-01' })
    expect(text(range)).toContain(
      '- Café (Pasillos): 2 veces, la última el 20 de diciembre de 2026; cada 25 días\n',
    )
    expect(text(range)).toContain(
      'Veces por mes, todos juntos (como mucho, los 12 últimos del periodo):\n- Noviembre 2026: 1\n- Diciembre 2026: 2\n',
    )
  })

  it('tells a product not bought in the period from one never bought', async () => {
    const { ask } = await withHistory(SOME)
    const elsewhere = await ask({ search: ['molido'], month: '2026-11' })
    expect(elsewhere.isError).toBeFalsy()
    expect(text(elsewhere)).toBe(
      [
        'No hay compras de «molido» en noviembre de 2026.',
        'En todo el historial sí: 1 vez, el 1 de diciembre de 2026 (Café molido).',
        'Cada cuánto: todavía no hay un promedio (hacen falta compras en 3 días distintos de los últimos 12 meses).',
        CONTEXT,
      ].join('\n'),
    )
    expect(elsewhere.structuredContent).toMatchObject({
      times: 0,
      products: [],
      detail: {
        allTime: {
          times: 1,
          lastBoughtOn: '2026-12-01',
          products: [{ name: 'Café molido', times: 1, lastBoughtOn: '2026-12-01' }],
        },
      },
    })

    for (const args of [{}, { month: '2026-11' }]) {
      const never = await ask({ search: ['mantequilla'], ...args })
      expect(never.isError).toBeFalsy()
      expect(text(never)).toBe(
        `No hay ninguna compra de «mantequilla» en el historial. Si puede estar con otro nombre o en otro idioma, búscalo también así.\n${CONTEXT}`,
      )
      expect(never.structuredContent?.detail).not.toHaveProperty('allTime')
    }
  })

  it('brings 50 purchases at most, the newest, and says so', async () => {
    const test = await withHistory([['Pan', '2026-10-01']])
    for (let i = 0; i < 49; i++) await buy(test, 'ana@example.com', 'Pan', '2026-12-10')
    expect(text(await test.ask({ search: ['pan'] }))).not.toContain('más recientes de')

    await buy(test, 'ana@example.com', 'Pan', '2026-12-11')
    const answer = await test.ask({ search: ['pan'] })
    expect(text(answer)).toContain(
      '\nSon las 50 más recientes de 51: para ver las demás, pide un periodo más corto con «from» y «to».\n',
    )
    const detail = answer.structuredContent?.detail as { purchases: { boughtOn: string }[] }
    expect(detail.purchases).toHaveLength(50)
    expect(detail.purchases.at(-1)?.boughtOn).toBe('2026-12-10')
    expect(answer.structuredContent).toMatchObject({ times: 51, detail: { morePurchases: 1 } })
  })

  it('sees only the purchases of its own account', async () => {
    const test = await withHistory(SOME)
    const beto = await account(test, 'beto@example.com')
    await buy(test, 'beto@example.com', 'Té', '2026-12-05')
    const asBeto = await connect(test.app, { 'x-api-key': beto.token })
    const month = await asBeto.call('purchase_history')
    expect(names(month)).toEqual(['Té'])
    expect(month.structuredContent).toMatchObject({ times: 1, historyStart: '2026-12' })
    const search = await asBeto.call('purchase_history', { search: ['café'], month: '2026-12' })
    expect(search.structuredContent).toMatchObject({ times: 0, products: [] })
    expect(text(search)).toContain('No hay ninguna compra de «café» en el historial.')
    expect(names(await test.ask())).not.toContain('Té')
  })

  it('has what mark_bought just marked, and changes nothing', async () => {
    const test = await withHistory([])
    await test.call('mark_bought', { items: ['2 cafés'], addMissing: true })
    const before = await test.ana.list()
    const answer = await test.ask({ search: ['café'] })
    expect(text(answer)).toContain('- 23 de diciembre de 2026: Cafés · 2')
    expect(await test.ana.list()).toEqual(before)
  })

  it('is the only one that brings up the history', async () => {
    const { call } = await withHistory(SOME)
    const answers = [
      await call('add_items', { items: [{ name: 'Café' }, { name: 'Pan' }] }),
      await call('mark_bought', { items: ['café', 'té'] }),
      await call('mark_bought', { items: ['café'], bought: false }),
      await call('list_items', { status: 'all' }),
      await call('remove_items', { items: ['café'] }),
      await call('clear_list', { scope: 'all' }),
    ]
    for (const answer of answers) {
      expect(answer.isError).toBeFalsy()
      expect(JSON.stringify(answer)).not.toMatch(/historial|history|veces|2026/i)
    }
  })

  it('tells the model when to use it, and how to undo a purchase', async () => {
    const { app, ana } = await setup()
    const { client } = await connect(app, { 'x-api-key': ana.token })
    const instructions = client.getInstructions() ?? ''
    expect(instructions).toContain('purchase_history')
    expect(instructions).toContain('addMissing')
    expect(instructions).toContain('antes de 12 horas')
    expect(instructions).toContain(
      'No consultes ni menciones lo comprado ni el historial si la persona no pregunta por ello.',
    )
    const { tools } = await client.listTools()
    const tool = tools.find((candidate) => candidate.name === 'purchase_history')
    expect(tool?.description).toContain('Úsala solo si pregunta por ello')
    expect(tool?.description).toContain('list_items')
    expect(tool?.inputSchema.required ?? []).toEqual([])
    expect(tool?.outputSchema).toBeDefined()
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
    expect(tools).toHaveLength(6)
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
