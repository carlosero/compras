import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { periodOf } from '../../shared/purchases'
import type { SectionId } from '../../shared/sections'
import { itemKey } from '../../shared/text'
import type { Sql } from '../sql'
import { makeTestDatabase, TEST_EMAIL } from '../test-helpers'
import { Accounts } from './accounts'
import { History } from './history'

const NOVEMBER = periodOf('2026-11')
const DECEMBER = periodOf('2026-12')

interface Bought {
  quantity?: string
  section?: SectionId
  /** When, if noon in UTC of its day is not enough. */
  at?: string
}

/** A list with its history; `today` is noon in UTC of that day unless it brings a time. */
async function setup({ today = '2026-12-23', timeZone = null as string | null } = {}) {
  const sql = await makeTestDatabase()
  const now = Date.parse(today.includes('T') ? today : `${today}T12:00:00Z`)
  const listId = await makeList(sql, TEST_EMAIL, timeZone)
  return {
    sql,
    listId,
    history: new History(sql, () => now),
    buy: (name: string, day: string, bought?: Bought) => buy(sql, listId, name, day, bought),
  }
}

async function makeList(sql: Sql, email: string, timeZone: string | null = null) {
  const user = await new Accounts(sql).createUser(email, '$2b$04$not-a-real-hash')
  if (user === 'email_taken') throw new Error('email taken')
  await sql.query('UPDATE lists SET time_zone = $2 WHERE id = $1', [user.listId, timeZone])
  return user.listId
}

/** A purchase as it is in the table, whatever the app would have done. */
async function buy(
  sql: Sql,
  listId: string,
  name: string,
  day: string,
  { quantity = '', section = 'aisles', at = `${day}T12:00:00Z` }: Bought = {},
) {
  await sql.query(
    `INSERT INTO purchases
       (list_id, item_id, name, name_key, quantity, section, bought_at, bought_on, marked_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $7)`,
    [listId, randomUUID(), name, itemKey(name), quantity, section, at, day],
  )
}

const names = (products: { name: string }[]) => products.map((product) => product.name)

describe('today', () => {
  // Already December in UTC, still the last night of November further west.
  const lastNight = '2026-12-01T03:00:00Z'

  it('is the day in UTC while the list has no time zone', async () => {
    const { history, listId } = await setup({ today: lastNight })
    expect(await history.today(listId)).toBe('2026-12-01')
  })

  it('is still the last day of the month west of UTC', async () => {
    const { history, listId } = await setup({ today: lastNight, timeZone: 'America/New_York' })
    expect(await history.today(listId)).toBe('2026-11-30')
  })

  it('does not make one up for a list that does not exist', async () => {
    const { history } = await setup()
    await expect(history.today(randomUUID())).rejects.toThrow('does not exist')
  })
})

describe('period', () => {
  it('adds up a month, both ends included, the most bought first', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café', '2026-10-31')
    await buy('Pan', '2026-11-01')
    await buy('Leche', '2026-11-10', { section: 'dairy' })
    await buy('Leche', '2026-11-30', { section: 'dairy' })
    await buy('Café', '2026-12-01')

    expect(await history.period(listId, NOVEMBER)).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      times: 3,
      products: [
        { name: 'Leche', section: 'dairy', times: 2, lastBoughtOn: '2026-11-30', everyDays: null },
        { name: 'Pan', section: 'aisles', times: 1, lastBoughtOn: '2026-11-01', everyDays: null },
      ],
    })
  })

  it('adds up a range across two years, both ends included', async () => {
    const { history, listId, buy } = await setup({ today: '2027-01-15' })
    for (const day of ['2026-12-29', '2026-12-30', '2027-01-02', '2027-01-03']) {
      await buy('Pan', day)
    }
    const summary = await history.period(listId, { from: '2026-12-30', to: '2027-01-02' })
    expect(summary).toMatchObject({ from: '2026-12-30', to: '2027-01-02', times: 2 })
    expect(summary.products).toMatchObject([{ times: 2, lastBoughtOn: '2027-01-02' }])
  })

  it('is empty when nothing was bought in it', async () => {
    const { history, listId, buy } = await setup()
    await buy('Pan', '2026-11-05')
    expect(await history.period(listId, DECEMBER)).toEqual({ ...DECEMBER, times: 0, products: [] })
  })

  it('is empty in a list without purchases', async () => {
    const { history, listId } = await setup()
    expect(await history.period(listId, DECEMBER)).toEqual({ ...DECEMBER, times: 0, products: [] })
  })

  it('breaks a tie by the one bought last, even on the same day', async () => {
    const { history, listId, buy } = await setup()
    await buy('Arroz', '2026-12-05', { at: '2026-12-05T10:00:00Z' })
    await buy('Pan', '2026-12-05', { at: '2026-12-05T18:00:00Z' })
    await buy('Café', '2026-12-05', { at: '2026-12-05T14:00:00Z' })
    expect(names((await history.period(listId, DECEMBER)).products)).toEqual([
      'Pan',
      'Café',
      'Arroz',
    ])
  })

  it('keeps a fixed order for what was bought at the same moment', async () => {
    const { history, listId, buy } = await setup()
    for (const name of ['Pan', 'Arroz', 'Sal', 'Café']) await buy(name, '2026-12-05')
    expect(names((await history.period(listId, DECEMBER)).products)).toEqual([
      'Arroz',
      'Café',
      'Pan',
      'Sal',
    ])
  })

  it('takes name, section and last day from the last purchase in the period', async () => {
    const { history, listId, buy } = await setup()
    // Kept in another order than bought: without signal they arrive late.
    await buy('Tomate cherry', '2026-11-20', { section: 'produce' })
    await buy('tomates Cherry', '2026-11-03', { section: 'aisles' })
    await buy('TOMATES CHERRY', '2026-12-02', { section: 'dairy' })
    expect((await history.period(listId, NOVEMBER)).products).toMatchObject([
      { name: 'Tomate cherry', section: 'produce', times: 2, lastBoughtOn: '2026-11-20' },
    ])
  })

  it('takes the one kept last when two were bought at the same moment', async () => {
    const { history, listId, buy } = await setup()
    await buy('Tomates', '2026-12-05', { section: 'aisles' })
    await buy('Tomate', '2026-12-05', { section: 'produce' })
    expect((await history.period(listId, DECEMBER)).products).toMatchObject([
      { name: 'Tomate', section: 'produce' },
    ])
  })

  it('counts singular and plural as one product', async () => {
    const { history, listId, buy } = await setup()
    await buy('Limón', '2026-12-01')
    await buy('Limones', '2026-12-02')
    await buy('limon', '2026-12-03')
    const { products, times } = await history.period(listId, DECEMBER)
    expect(times).toBe(3)
    expect(products).toMatchObject([{ name: 'limon', times: 3 }])
  })

  it('says how often each one is bought from the last 12 months, not from the period', async () => {
    const { history, listId, buy } = await setup()
    for (const day of ['2026-10-01', '2026-10-11', '2026-10-21']) await buy('Café', day)
    await buy('Pan', '2026-10-02')
    await buy('Café', '2026-12-01')
    await buy('Pan', '2026-12-01')
    const { products } = await history.period(listId, DECEMBER)
    // 61 days in 3 gaps.
    expect(products).toMatchObject([
      { name: 'Café', times: 1, everyDays: 20 },
      { name: 'Pan', times: 1, everyDays: null },
    ])
  })

  it('says how often in an old period too, from today', async () => {
    const { history, listId, buy } = await setup()
    // In 2024, every day; lately, every ten.
    for (const day of ['2024-03-01', '2024-03-02', '2024-03-03']) await buy('Café', day)
    for (const day of ['2026-12-01', '2026-12-11', '2026-12-21']) await buy('Café', day)
    const { products } = await history.period(listId, periodOf('2024-03'))
    expect(products).toMatchObject([{ times: 3, lastBoughtOn: '2024-03-03', everyDays: 10 }])
  })
})

describe('product', () => {
  const limit = 10

  it('adds up every name that has the word, and says which', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café', '2026-11-20', { quantity: '1 kg' })
    await buy('Café molido', '2026-12-01')
    await buy('Café', '2026-12-10', { quantity: '2' })
    await buy('Pan', '2026-12-11')

    const found = await history.product(listId, { search: ['café'] }, { limit })
    expect(found).toMatchObject({
      times: 3,
      everyDays: 10,
      lastBoughtOn: '2026-12-10',
      products: [
        { name: 'Café', section: 'aisles', times: 2, lastBoughtOn: '2026-12-10', everyDays: null },
        { name: 'Café molido', times: 1, lastBoughtOn: '2026-12-01', everyDays: null },
      ],
      purchases: [
        { name: 'Café', quantity: '2', boughtOn: '2026-12-10' },
        { name: 'Café molido', quantity: '', boughtOn: '2026-12-01' },
        { name: 'Café', quantity: '1 kg', boughtOn: '2026-11-20' },
      ],
    })
  })

  it.each([
    ['capitals and no accent', 'CAFE'],
    ['a plural', 'cafés'],
    ['several words in another order', 'molidos cafe'],
    ['words that are not together', 'café oscuro'],
    ['signs and spaces', '  ¡café,  molido! '],
  ])('finds «Café molido oscuro» with %s', async (_what, text) => {
    const { history, listId, buy } = await setup()
    await buy('Café molido oscuro', '2026-12-01')
    await buy('Pan molido', '2026-12-02')
    const { products } = await history.product(listId, { search: [text] }, { limit })
    expect(names(products)).toEqual(['Café molido oscuro'])
  })

  it('does not find part of a word, nor a name without one of the words', async () => {
    const { history, listId, buy } = await setup()
    await buy('Panela', '2026-12-01')
    await buy('Café', '2026-12-01')
    expect((await history.product(listId, { search: ['pan'] }, { limit })).times).toBe(0)
    expect((await history.product(listId, { search: ['café molido'] }, { limit })).times).toBe(0)
  })

  it('counts once what fits several texts', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café', '2026-12-01')
    await buy('Coffee', '2026-12-02')
    await buy('Café coffee time', '2026-12-03')
    await buy('Té', '2026-12-04')
    const query = { search: ['café', 'coffee', 'cafés'] }
    const { times, products, purchases, months } = await history.product(listId, query, { limit })
    expect(times).toBe(3)
    expect(products.map((product) => product.times)).toEqual([1, 1, 1])
    expect(names(purchases)).toEqual(['Café coffee time', 'Coffee', 'Café'])
    expect(months.at(-1)).toEqual({ month: '2026-12', times: 3 })
  })

  it('finds nothing with texts without letters or digits', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café', '2026-12-01')
    for (const query of [{ search: ['', ' ¡! '] }, { search: [] }, { name: '¿?' }]) {
      expect(await history.product(listId, query, { limit })).toMatchObject({
        products: [],
        times: 0,
        everyDays: null,
        lastBoughtOn: null,
        purchases: [],
      })
    }
    // One next to a good one takes nothing from it, and adds nothing.
    await buy('Pan', '2026-12-02')
    const { products } = await history.product(listId, { search: ['¡!', 'pan'] }, { limit })
    expect(names(products)).toEqual(['Pan'])
  })

  it('takes only that product with `name`, in singular or plural', async () => {
    const { history, listId, buy } = await setup()
    await buy('Tomate', '2026-12-01')
    await buy('Tomates', '2026-12-02')
    await buy('Tomate cherry', '2026-12-03')
    const exact = await history.product(listId, { name: 'TOMATES' }, { limit })
    expect(exact.products).toMatchObject([{ name: 'Tomates', times: 2 }])
    expect(names(exact.purchases)).toEqual(['Tomates', 'Tomate'])
    const wide = await history.product(listId, { search: ['TOMATES'] }, { limit })
    expect(names(wide.products)).toEqual(['Tomates', 'Tomate cherry'])
  })

  it('does not say how often with fewer than three purchases', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café', '2026-12-01')
    await buy('Café', '2026-12-11')
    const found = await history.product(listId, { name: 'Café' }, { limit })
    expect(found).toMatchObject({ times: 2, everyDays: null, products: [{ everyDays: null }] })
  })

  it('does not say how often with three purchases on the same day', async () => {
    const { history, listId, buy } = await setup()
    for (const hour of ['09', '12', '20']) {
      await buy('Café', '2026-12-01', { at: `2026-12-01T${hour}:00:00Z` })
    }
    const found = await history.product(listId, { name: 'Café' }, { limit })
    expect(found).toMatchObject({ times: 3, everyDays: null, products: [{ everyDays: null }] })
  })

  it('counts two on the same day as one for how often, and as two in the times', async () => {
    const { history, listId, buy } = await setup()
    for (const day of ['2026-12-01', '2026-12-01', '2026-12-11', '2026-12-21']) {
      await buy('Café', day)
    }
    const found = await history.product(listId, { name: 'Café' }, { limit })
    expect(found).toMatchObject({ times: 4, everyDays: 10, products: [{ everyDays: 10 }] })
  })

  it('says how often of all the names together, with different days counted once', async () => {
    const { history, listId, buy } = await setup()
    for (const day of ['2026-12-01', '2026-12-09', '2026-12-17']) await buy('Café', day)
    for (const day of ['2026-12-01', '2026-12-05', '2026-12-13']) await buy('Coffee', day)
    const found = await history.product(listId, { search: ['café', 'coffee'] }, { limit })
    // 1, 5, 9, 13 and 17: neither one's average nor the average of both.
    expect(found.everyDays).toBe(4)
    expect(found.products).toMatchObject([
      { name: 'Café', everyDays: 8 },
      { name: 'Coffee', everyDays: 6 },
    ])
  })

  it('leaves out of how often what was bought a year ago or more', async () => {
    const { history, listId, buy } = await setup()
    // The day itself a year ago does not count; the next one does.
    for (const day of ['2024-05-01', '2025-12-23', '2026-12-02', '2026-12-12']) {
      await buy('Café', day)
      await buy('Pan', day)
    }
    await buy('Pan', '2025-12-24')
    const coffee = await history.product(listId, { name: 'Café' }, { limit })
    expect(coffee).toMatchObject({ times: 4, everyDays: null, products: [{ everyDays: null }] })
    // From 2025-12-24 to 2026-12-12 there are 353 days, in 2 gaps.
    const bread = await history.product(listId, { name: 'Pan' }, { limit })
    expect(bread).toMatchObject({ times: 5, everyDays: 177, products: [{ everyDays: 177 }] })
  })

  it('counts a day after today: bought further east, and back', async () => {
    const { history, listId, buy } = await setup({
      today: '2026-12-23T20:00:00Z',
      timeZone: 'America/Los_Angeles',
    })
    await buy('Café', '2026-12-04')
    await buy('Café', '2026-12-14')
    await buy('Café', '2026-12-24', { at: '2026-12-23T16:00:00Z' })
    const found = await history.product(listId, { name: 'Café' }, { limit })
    expect(found).toMatchObject({ times: 3, everyDays: 10, lastBoughtOn: '2026-12-24' })
    expect(found.months.at(-1)).toEqual({ month: '2026-12', times: 3 })
    expect(found.purchases[0]?.boughtOn).toBe('2026-12-24')

    // Bought again once back: the last one is this, although its day is earlier.
    await buy('Café', '2026-12-23', { at: '2026-12-23T19:00:00Z' })
    const again = await history.product(listId, { name: 'Café' }, { limit })
    expect(again.lastBoughtOn).toBe('2026-12-23')
    expect(again.purchases[0]?.boughtOn).toBe('2026-12-23')
  })

  it('gives this month and the 11 before, with 0 where there is nothing', async () => {
    const { history, listId, buy } = await setup({ today: '2027-02-10' })
    // The first one is out of the months, but not of the times.
    for (const day of ['2026-02-28', '2026-03-01', '2026-12-31', '2027-01-01', '2027-01-20']) {
      await buy('Café', day)
    }
    const { months, times } = await history.product(listId, { name: 'Café' }, { limit })
    expect(times).toBe(5)
    expect(months).toEqual([
      { month: '2026-03', times: 1 },
      { month: '2026-04', times: 0 },
      { month: '2026-05', times: 0 },
      { month: '2026-06', times: 0 },
      { month: '2026-07', times: 0 },
      { month: '2026-08', times: 0 },
      { month: '2026-09', times: 0 },
      { month: '2026-10', times: 0 },
      { month: '2026-11', times: 0 },
      { month: '2026-12', times: 1 },
      { month: '2027-01', times: 2 },
      { month: '2027-02', times: 0 },
    ])
  })

  it('ends the months in the one of the list, not in the one in UTC', async () => {
    const lastNight = { today: '2026-12-01T03:00:00Z' }
    const utc = await setup(lastNight)
    const west = await setup({ ...lastNight, timeZone: 'America/New_York' })
    const monthsOf = async ({ history, listId }: typeof utc) =>
      (await history.product(listId, { name: 'Café' }, { limit })).months.map(({ month }) => month)
    expect((await monthsOf(utc)).at(-1)).toBe('2026-12')
    expect((await monthsOf(west)).at(-1)).toBe('2026-11')
    expect((await monthsOf(west)).at(0)).toBe('2025-12')
  })

  it('takes everything from the period, except how often', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café molido', '2026-10-31')
    await buy('CAFÉ', '2026-11-01', { quantity: '1 kg' })
    await buy('Café', '2026-11-20')
    await buy('café', '2026-12-10')
    const period = { from: '2026-11-01', to: '2026-12-09' }
    expect(await history.product(listId, { search: ['café'] }, { period, limit })).toEqual({
      // Of «Café» alone, 39 days in 2 gaps; together, 40 in 3.
      products: [
        { name: 'Café', section: 'aisles', times: 2, lastBoughtOn: '2026-11-20', everyDays: 20 },
      ],
      times: 2,
      everyDays: 13,
      lastBoughtOn: '2026-11-20',
      months: [
        { month: '2026-11', times: 2 },
        { month: '2026-12', times: 0 },
      ],
      purchases: [
        { name: 'Café', quantity: '', boughtOn: '2026-11-20' },
        { name: 'CAFÉ', quantity: '1 kg', boughtOn: '2026-11-01' },
      ],
    })
  })

  it('has nothing in a period without purchases, and still says how often', async () => {
    const { history, listId, buy } = await setup()
    for (const day of ['2026-10-01', '2026-10-11', '2026-10-21']) await buy('Café', day)
    const options = { period: NOVEMBER, limit }
    expect(await history.product(listId, { name: 'Café' }, options)).toEqual({
      products: [],
      times: 0,
      everyDays: 10,
      lastBoughtOn: null,
      months: [{ month: '2026-11', times: 0 }],
      purchases: [],
    })
  })

  it('gives the last 12 months of a longer period', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café', '2025-01-15')
    await buy('Café', '2025-07-01')
    await buy('Café', '2026-06-15')
    await buy('Café', '2026-06-16')
    const period = { from: '2025-01-01', to: '2026-06-15' }
    const found = await history.product(listId, { name: 'Café' }, { period, limit })
    expect(found.times).toBe(3)
    expect(found.months).toHaveLength(12)
    expect(found.months.at(0)).toEqual({ month: '2025-07', times: 1 })
    expect(found.months.at(-1)).toEqual({ month: '2026-06', times: 1 })
  })

  it('gives the last purchases up to the limit, newest first, and counts them all', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café', '2026-12-05', { quantity: 'noon' })
    await buy('Café', '2026-12-05', { quantity: 'night', at: '2026-12-05T22:00:00Z' })
    await buy('Café', '2026-12-01', { quantity: 'first' })
    await buy('Café', '2026-12-05', { quantity: 'noon, kept later' })
    const found = await history.product(listId, { name: 'Café' }, { limit: 3 })
    expect(found.times).toBe(4)
    expect(found.purchases.map((purchase) => purchase.quantity)).toEqual([
      'night',
      'noon, kept later',
      'noon',
    ])
  })
})

describe('firstMonth', () => {
  it('is the month of the first purchase, whatever the order they came in', async () => {
    const { history, listId, buy } = await setup()
    await buy('Café', '2026-11-30')
    await buy('Pan', '2025-12-31')
    await buy('Café', '2026-12-01')
    expect(await history.firstMonth(listId)).toBe('2025-12')
  })

  it('is null without purchases', async () => {
    const { history, listId } = await setup()
    expect(await history.firstMonth(listId)).toBeNull()
  })
})

it('never mixes the purchases of two accounts', async () => {
  const { sql, history, listId, buy: buyHere } = await setup()
  const otherId = await makeList(sql, 'beto@example.com')
  await buyHere('Café', '2026-12-05', { quantity: 'mine' })
  for (const day of ['2026-10-01', '2026-12-01', '2026-12-10', '2026-12-20']) {
    await buy(sql, otherId, 'Café', day, { quantity: 'theirs', section: 'dairy' })
    await buy(sql, otherId, 'Café secreto', day)
  }

  const mine = { name: 'Café', section: 'aisles', times: 1, lastBoughtOn: '2026-12-05' }
  expect(await history.period(listId, DECEMBER)).toEqual({
    ...DECEMBER,
    times: 1,
    products: [{ ...mine, everyDays: null }],
  })
  for (const query of [{ name: 'Café' }, { search: ['café'] }]) {
    const found = await history.product(listId, query, { limit: 10 })
    expect(found).toMatchObject({
      times: 1,
      everyDays: null,
      products: [mine],
      purchases: [{ quantity: 'mine' }],
    })
    expect(found.purchases).toHaveLength(1)
    expect(found.months.at(-1)).toEqual({ month: '2026-12', times: 1 })
    expect(found.months.at(-3)).toEqual({ month: '2026-10', times: 0 })
  }
  expect(await history.firstMonth(listId)).toBe('2026-12')
  expect(await history.firstMonth(otherId)).toBe('2026-10')
  expect((await history.period(otherId, DECEMBER)).times).toBe(6)
})
