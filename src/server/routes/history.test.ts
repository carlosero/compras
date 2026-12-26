import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ApiErrorBody } from '../../shared/api'
import { ITEM_NAME_MAX } from '../../shared/item'
import {
  MAX_PRODUCT_PURCHASES,
  type MonthHistoryResponse,
  type ProductHistoryResponse,
} from '../../shared/purchases'
import type { SectionId } from '../../shared/sections'
import { itemKey } from '../../shared/text'
import { TIME_ZONE_HEADER } from '../../shared/timezone'
import { makeTestApp, TEST_EMAIL } from '../test-helpers'

const OTHER_EMAIL = 'beto@example.com'

interface Bought {
  quantity?: string
  section?: SectionId
}

/** The app on December 5, 2026 (or at `start`), with one account and others on demand. */
async function setup(start?: string) {
  const test = await makeTestApp({ start: start ? Date.parse(start) : undefined })

  async function account(email: string) {
    const cookie = await test.register(email)
    const get = async <T>(path: string, params: string[][], headers: Record<string, string>) => {
      const res = await test.app.request(`/api${path}?${new URLSearchParams(params)}`, {
        headers: { cookie, ...headers },
      })
      return { status: res.status, body: (await res.json()) as T }
    }
    return {
      month: <T = MonthHistoryResponse>(
        params: Record<string, string> | string[][] = {},
        headers: Record<string, string> = {},
      ) => get<T>('/purchases', Array.isArray(params) ? params : Object.entries(params), headers),
      product: <T = ProductHistoryResponse>(params: Record<string, string> | string[][]) =>
        get<T>('/purchases/product', Array.isArray(params) ? params : Object.entries(params), {}),
      /** A purchase as it is in the table, at noon in UTC of its day. */
      buy: async (
        name: string,
        day: string,
        { quantity = '', section = 'aisles' }: Bought = {},
      ) => {
        await test.sql.query(
          `INSERT INTO purchases
             (list_id, item_id, name, name_key, quantity, section, bought_at, bought_on, marked_at)
           SELECT l.id, $2, $3, $4, $5, $6, $7, $8, $7
           FROM lists l JOIN users u ON u.id = l.user_id WHERE u.email = $1`,
          [email, randomUUID(), name, itemKey(name), quantity, section, `${day}T12:00:00Z`, day],
        )
      },
    }
  }

  return { ...test, account, ana: await account(TEST_EMAIL) }
}

describe('GET /api/purchases', () => {
  it('answers what was bought in a month, and only in it', async () => {
    const { ana } = await setup()
    await ana.buy('Leche', '2026-10-31', { section: 'dairy' })
    await ana.buy('Leche', '2026-11-01', { section: 'dairy' })
    await ana.buy('Leche', '2026-11-30', { section: 'dairy' })
    await ana.buy('Pan', '2026-12-01')

    expect(await ana.month({ month: '2026-11' })).toEqual({
      status: 200,
      body: {
        month: '2026-11',
        currentMonth: '2026-12',
        firstMonth: '2026-10',
        from: '2026-11-01',
        to: '2026-11-30',
        times: 2,
        products: [
          {
            name: 'Leche',
            section: 'dairy',
            times: 2,
            lastBoughtOn: '2026-11-30',
            everyDays: 15,
          },
        ],
      },
    })
  })

  it('puts the most bought first and, with the same times, the one bought last', async () => {
    const { ana } = await setup()
    await ana.buy('Huevos', '2026-11-02')
    await ana.buy('Café', '2026-11-03')
    await ana.buy('Leche', '2026-11-01')
    await ana.buy('Leche', '2026-11-02')

    const { body } = await ana.month({ month: '2026-11' })
    expect(body.products.map(({ name, times }) => [name, times])).toEqual([
      ['Leche', 2],
      ['Café', 1],
      ['Huevos', 1],
    ])
  })

  it('without a month, answers the current one', async () => {
    const { ana } = await setup()
    await ana.buy('Leche', '2026-11-30')
    await ana.buy('Pan', '2026-12-01')
    const { status, body } = await ana.month()
    expect(status).toBe(200)
    expect(body).toMatchObject({ month: '2026-12', currentMonth: '2026-12', times: 1 })
    expect(body.products).toMatchObject([{ name: 'Pan' }])
  })

  it.each([
    ['America/New_York', '2026-12-01T03:00:00Z', '2026-11'],
    ['Asia/Tokyo', '2026-11-30T20:00:00Z', '2026-12'],
  ])('the current one is that of the list, in %s', async (timeZone, start, month) => {
    const { ana } = await setup(start)
    const { body } = await ana.month({}, { [TIME_ZONE_HEADER]: timeZone })
    expect(body).toMatchObject({ month, currentMonth: month })
  })

  it('is empty without any history', async () => {
    const { ana } = await setup()
    expect(await ana.month()).toEqual({
      status: 200,
      body: {
        month: '2026-12',
        currentMonth: '2026-12',
        firstMonth: null,
        from: '2026-12-01',
        to: '2026-12-31',
        times: 0,
        products: [],
      },
    })
  })

  it.each([
    ['before the first purchase', '2026-01'],
    ['between two with purchases', '2026-11'],
    ['in the future', '2027-05'],
  ])('is empty for a month without purchases %s', async (_, month) => {
    const { ana } = await setup()
    await ana.buy('Leche', '2026-10-10')
    await ana.buy('Leche', '2026-12-01')
    expect(await ana.month({ month })).toMatchObject({
      status: 200,
      body: { month, currentMonth: '2026-12', firstMonth: '2026-10', times: 0, products: [] },
    })
  })

  it.each([
    ['a month that does not exist', [['month', '2026-13']]],
    ['a day', [['month', '2026-11-30']]],
    ['an empty month', [['month', '']]],
    [
      'a repeated month',
      [
        ['month', '2026-11'],
        ['month', '2026-12'],
      ],
    ],
  ])('refuses %s', async (_, params) => {
    const { ana } = await setup()
    const { status, body } = await ana.month<ApiErrorBody>(params)
    expect(status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: expect.stringContaining('El mes no es válido'),
    })
  })
})

describe('GET /api/purchases/product', () => {
  it('answers one product by its name, in all the history', async () => {
    const { ana } = await setup()
    await ana.buy('Leche', '2024-03-01', { section: 'dairy' })
    await ana.buy('Leche', '2026-11-20', { section: 'dairy', quantity: '2' })
    await ana.buy('Leche', '2026-11-25', { section: 'dairy' })
    await ana.buy('Leche', '2026-11-30', { section: 'dairy', quantity: '1 galón' })
    await ana.buy('Leche de coco', '2026-12-01')

    const { status, body } = await ana.product({ name: 'Leche' })
    expect(status).toBe(200)
    expect(body).toEqual({
      today: '2026-12-05',
      products: [
        { name: 'Leche', section: 'dairy', times: 4, lastBoughtOn: '2026-11-30', everyDays: 5 },
      ],
      times: 4,
      everyDays: 5,
      lastBoughtOn: '2026-11-30',
      months: expect.any(Array),
      purchases: [
        { name: 'Leche', quantity: '1 galón', boughtOn: '2026-11-30' },
        { name: 'Leche', quantity: '', boughtOn: '2026-11-25' },
        { name: 'Leche', quantity: '2', boughtOn: '2026-11-20' },
        { name: 'Leche', quantity: '', boughtOn: '2024-03-01' },
      ],
    })
    expect(body.months).toHaveLength(12)
    expect(body.months[0]).toEqual({ month: '2026-01', times: 0 })
    expect(body.months.slice(-2)).toEqual([
      { month: '2026-11', times: 3 },
      { month: '2026-12', times: 0 },
    ])
  })

  it('has no months before the first purchase of the list: a 0 there would be made up', async () => {
    const { ana, account } = await setup()
    await ana.buy('Pan', '2026-10-31')
    await ana.buy('Leche', '2026-11-20')
    // Another list has its own first month.
    await (await account(OTHER_EMAIL)).buy('Leche', '2026-08-01')

    for (const param of ['name', 'search']) {
      const { body } = await ana.product([[param, 'leche']])
      expect(body.months).toEqual([
        // Pan was already kept then, so there was no Leche.
        { month: '2026-10', times: 0 },
        { month: '2026-11', times: 1 },
        { month: '2026-12', times: 0 },
      ])
    }
  })

  it.each(['Plátanos', 'platano', '  PLATANOS '])('finds it written «%s»', async (name) => {
    const { ana } = await setup()
    await ana.buy('Plátano', '2026-11-01')
    await ana.buy('Plátanos', '2026-11-08')
    for (const param of ['name', 'search']) {
      const { body } = await ana.product([[param, name]])
      expect(body).toMatchObject({ times: 2, products: [{ name: 'Plátanos', times: 2 }] })
    }
  })

  it('adds up all the names that have the words of a search, in any order', async () => {
    const { ana } = await setup()
    await ana.buy('Leche', '2026-11-01')
    await ana.buy('Leche de coco', '2026-11-02')
    await ana.buy('Leche de coco', '2026-11-03')
    await ana.buy('Lechuga', '2026-11-04')

    const one = await ana.product({ search: 'leche' })
    expect(one.status).toBe(200)
    expect(one.body.times).toBe(3)
    expect(one.body.products.map(({ name }) => name)).toEqual(['Leche de coco', 'Leche'])
    expect(one.body.purchases).toHaveLength(3)

    const both = await ana.product({ search: 'coco leche' })
    expect(both.body.products.map(({ name }) => name)).toEqual(['Leche de coco'])
  })

  it('brings the last purchases up to the limit, and counts them all', async () => {
    const { ana, sql } = await setup()
    await sql.query(
      `INSERT INTO purchases
         (list_id, item_id, name, name_key, quantity, section, bought_at, bought_on, marked_at)
       SELECT l.id, gen_random_uuid(), 'Pan', $1, '', 'aisles', d, d::date, d
       FROM lists l, generate_series(1, $2::int) AS n,
            LATERAL (SELECT timestamptz '2026-12-01 12:00Z' - n * interval '1 day' AS d) AS days`,
      [itemKey('Pan'), MAX_PRODUCT_PURCHASES + 1],
    )
    const { body } = await ana.product({ name: 'pan' })
    expect(body.times).toBe(MAX_PRODUCT_PURCHASES + 1)
    expect(body.purchases).toHaveLength(MAX_PRODUCT_PURCHASES)
    expect(body.purchases[0]?.boughtOn).toBe('2026-11-30')
  })

  it.each(['name', 'search'])('is empty when nothing matches the %s', async (param) => {
    const { ana } = await setup()
    await ana.buy('Pan', '2026-11-01')
    expect(await ana.product([[param, 'leche']])).toMatchObject({
      status: 200,
      body: { products: [], times: 0, everyDays: null, lastBoughtOn: null, purchases: [] },
    })
  })

  it('has no months without any history', async () => {
    const { ana } = await setup()
    expect((await ana.product({ name: 'Leche' })).body.months).toEqual([])
  })

  it.each([
    ['neither a name nor a search', [], 'solo uno de los dos'],
    [
      'both of them',
      [
        ['name', 'Pan'],
        ['search', 'pan'],
      ],
      'solo uno de los dos',
    ],
    ['an empty name', [['name', '']], 'alguna letra o número'],
    ['a search without letters or digits', [['search', '¡!']], 'alguna letra o número'],
    ['a text that is too long', [['name', 'a'.repeat(ITEM_NAME_MAX + 1)]], 'como mucho'],
    [
      'a repeated name',
      [
        ['name', 'Pan'],
        ['name', 'Leche'],
      ],
      'El texto no es válido',
    ],
    [
      'a repeated search',
      [
        ['search', 'pan'],
        ['search', 'leche'],
      ],
      'El texto no es válido',
    ],
  ])('refuses %s', async (_, params, message) => {
    const { ana } = await setup()
    const { status, body } = await ana.product<ApiErrorBody>(params)
    expect(status).toBe(400)
    expect(body).toMatchObject({
      code: 'bad_request',
      error: expect.stringContaining(message),
    })
  })
})

describe('whose history it is', () => {
  it.each(['', '/product?name=Leche'])('needs a session: /purchases%s', async (path) => {
    const { app } = await setup()
    const res = await app.request(`/api/purchases${path}`)
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ code: 'unauthorized' })
  })

  it('two accounts do not see each other', async () => {
    const { ana, account } = await setup()
    const beto = await account(OTHER_EMAIL)
    await ana.buy('Leche', '2026-10-01')
    await ana.buy('Leche', '2026-12-01')
    await beto.buy('Leche', '2026-12-02', { quantity: '3' })

    expect((await ana.month()).body).toMatchObject({ times: 1, firstMonth: '2026-10' })
    expect((await beto.month()).body).toMatchObject({ times: 1, firstMonth: '2026-12' })
    for (const param of ['name', 'search']) {
      const query = [[param, 'leche']]
      expect((await ana.product(query)).body.purchases).toMatchObject([
        { boughtOn: '2026-12-01' },
        { boughtOn: '2026-10-01' },
      ])
      expect((await beto.product(query)).body.purchases).toEqual([
        { name: 'Leche', quantity: '3', boughtOn: '2026-12-02' },
      ])
    }
  })
})
