import { describe, expect, it } from 'vitest'
import type {
  AddItemInput,
  AddItemsResponse,
  Item,
  UpdateItemBody,
  UpdateItemResponse,
} from '../../shared/item'
import { MAX_PRODUCTS_PER_LIST, type ProductsResponse } from '../../shared/products'
import { jsonInit, makeTestApp } from '../test-helpers'

/** The app with two accounts, Ana and Beto, and JSON helpers for each. */
async function setup() {
  const test = await makeTestApp()
  const as = (cookie: string) => {
    const call = async <T>(method: string, path: string, body?: unknown) => {
      const res = await test.app.request(`/api${path}`, jsonInit(method, body, { cookie }))
      const text = await res.text()
      return { status: res.status, body: (text ? JSON.parse(text) : null) as T }
    }
    const add = async (items: AddItemInput[]) =>
      (await call<AddItemsResponse>('POST', '/items', { items })).body.results.map((r) => r.item)
    return {
      add,
      /** Adds one and returns it as it was added. */
      addOne: async (item: AddItemInput) => (await add([item]))[0] as Item,
      update: (id: string, patch: UpdateItemBody) =>
        call<UpdateItemResponse>('PATCH', `/items/${id}`, patch),
      remove: (id: string) => call('DELETE', `/items/${id}`),
      products: async () => (await call<ProductsResponse>('GET', '/products')).body.products,
    }
  }
  const ana = as(await test.register('ana@example.com'))
  const beto = as(await test.register('beto@example.com'))
  return { ...test, ana, beto }
}

describe('the sections of what is added', () => {
  it('come from the dictionary when the entry brings none', async () => {
    const { ana } = await setup()
    const items = await ana.add([
      { name: 'Pechuga de pollo' },
      { name: 'leche' },
      { name: 'Jugo de naranja' },
      { name: 'fresas' },
      { name: 'Leche condensada' },
      { name: 'cosa rara' },
      { name: 'Tortillas', section: 'dairy' },
    ])
    expect(items.map((item) => [item.name, item.section])).toEqual([
      ['Pechuga de pollo', 'meat'],
      ['Leche', 'dairy'],
      ['Jugo de naranja', 'aisles'],
      ['Fresas', 'produce'],
      ['Leche condensada', 'aisles'],
      ['Cosa rara', 'aisles'],
      ['Tortillas', 'dairy'],
    ])
  })

  it('follow a correction by hand: «Tortillas» moved to Dairy, only in that account', async () => {
    const { ana, beto } = await setup()
    const tortillas = await ana.addOne({ name: 'Tortillas' })
    expect(tortillas.section).toBe('aisles')

    const moved = await ana.update(tortillas.id, { section: 'dairy' })
    expect(moved.body.item?.section).toBe('dairy')
    await ana.remove(tortillas.id)

    expect((await ana.addOne({ name: 'tortillas' })).section).toBe('dairy')
    expect((await beto.addOne({ name: 'tortillas' })).section).toBe('aisles')
  })

  it('keep what was corrected by hand, even if something is added elsewhere later', async () => {
    const { ana } = await setup()
    const first = await ana.addOne({ name: 'Tortillas' })
    await ana.update(first.id, { section: 'dairy' })
    await ana.remove(first.id)
    // Claude, say, puts them in Pasillos this once.
    const second = await ana.addOne({ name: 'Tortillas', section: 'aisles' })
    expect(second.section).toBe('aisles')
    await ana.remove(second.id)
    expect((await ana.addOne({ name: 'tortillas' })).section).toBe('dairy')
  })

  it('follow the last time otherwise', async () => {
    const { ana } = await setup()
    const first = await ana.addOne({ name: 'Mole', section: 'meat' })
    await ana.remove(first.id)
    expect((await ana.addOne({ name: 'mole' })).section).toBe('meat')
  })
})

describe('GET /api/products', () => {
  it('needs a session', async () => {
    const { app } = await makeTestApp()
    expect((await app.request('/api/products')).status).toBe(401)
  })

  it('starts empty', async () => {
    const { ana } = await setup()
    expect(await ana.products()).toEqual([])
  })

  it('remembers each name: how it was written, its section, how often and when', async () => {
    const { ana, beto, clock } = await setup()
    const start = new Date(clock.now).toISOString()
    const [pan] = await ana.add([{ name: 'Pan' }, { name: 'leche' }])
    expect(await ana.products()).toEqual([
      { name: 'Leche', section: 'dairy', timesAdded: 1, lastAddedAt: start },
      { name: 'Pan', section: 'aisles', timesAdded: 1, lastAddedAt: start },
    ])

    // Bought and added again: one time more.
    clock.now += 60_000
    await ana.update(pan?.id ?? '', { bought: true })
    await ana.add([{ name: 'panes' }])
    // Added while it is still pending: not one time more.
    await ana.add([{ name: 'Pan', quantity: '2' }])
    // Removed and added again, written another way.
    clock.now += 60_000
    await ana.remove(pan?.id ?? '')
    await ana.add([{ name: 'PAN' }])

    const later = new Date(clock.now).toISOString()
    expect(await ana.products()).toEqual([
      { name: 'PAN', section: 'aisles', timesAdded: 3, lastAddedAt: later },
      { name: 'Leche', section: 'dairy', timesAdded: 1, lastAddedAt: start },
    ])
    expect(await beto.products()).toEqual([])
  })

  it('learns nothing from «Deshacer»', async () => {
    const { ana } = await setup()
    const pan = await ana.addOne({ name: 'Pan' })
    await ana.remove(pan.id)
    await ana.add([pan])
    expect(await ana.products()).toMatchObject([{ name: 'Pan', timesAdded: 1 }])
  })

  it('keeps a correction under the new name when renaming too', async () => {
    const { ana } = await setup()
    const tortillas = await ana.addOne({ name: 'Tortillas' })
    await ana.update(tortillas.id, { name: 'Tortillas de harina', section: 'dairy' })
    // Only the name changes: nothing to learn.
    await ana.update(tortillas.id, { name: 'Tortillas de maíz' })
    const products = await ana.products()
    expect(products.map((p) => [p.name, p.section])).toEqual(
      expect.arrayContaining([
        ['Tortillas', 'aisles'],
        ['Tortillas de harina', 'dairy'],
      ]),
    )
    expect(products).toHaveLength(2)
  })

  it(`keeps at most ${MAX_PRODUCTS_PER_LIST}, forgetting the automatic ones added longest ago`, async () => {
    const { ana, sql, clock } = await setup()
    const old = await ana.addOne({ name: 'Arroz' })
    const corrected = await ana.addOne({ name: 'Tortillas' })
    await ana.update(corrected.id, { section: 'dairy' })
    const [list] = await sql.query<{ id: string }>(
      "SELECT l.id FROM lists l JOIN users u ON u.id = l.user_id WHERE u.email = 'ana@example.com'",
    )
    // Fill up to the limit with names added later than those two.
    await sql.query(
      `INSERT INTO products (list_id, name_key, name, section, section_source, last_added_at)
       SELECT $1, 'cosa ' || n, 'Cosa ' || n, 'aisles', 'auto', $3::timestamptz + n * interval '1 s'
       FROM generate_series(1, $2::int) AS n`,
      [list?.id, MAX_PRODUCTS_PER_LIST - 2, new Date(clock.now).toISOString()],
    )
    expect(await ana.products()).toHaveLength(MAX_PRODUCTS_PER_LIST)

    clock.now += 3_600_000
    await ana.add([{ name: 'Café' }])
    const products = await ana.products()
    expect(products).toHaveLength(MAX_PRODUCTS_PER_LIST)
    const names = new Set(products.map((p) => p.name))
    expect(names.has('Café')).toBe(true)
    expect(names.has('Tortillas')).toBe(true)
    expect(names.has(old.name)).toBe(false)
  })
})
