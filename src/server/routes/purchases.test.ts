import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ApiErrorBody } from '../../shared/api'
import type {
  AddItemInput,
  AddItemsResponse,
  Item,
  ListSnapshot,
  UpdateItemBody,
  UpdateItemResponse,
} from '../../shared/item'
import { itemKey } from '../../shared/text'
import { TIME_ZONE_HEADER } from '../../shared/timezone'
import { Lists } from '../domain/list'
import { MAX_PURCHASES_PER_LIST } from '../domain/purchases'
import type { Sql } from '../sql'
import { jsonInit, makeTestApp, TEST_EMAIL } from '../test-helpers'

const OTHER_EMAIL = 'beto@example.com'
const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

const iso = (time: number) => new Date(time).toISOString()

interface PurchaseRow {
  item_id: string
  name: string
  name_key: string
  quantity: string
  section: string
  bought_at: Date | string
  bought_on: string
}

/** The purchases of an account as they are in the database, the first one kept first. */
async function purchasesOf(sql: Sql, email: string) {
  const rows = await sql.query<PurchaseRow>(
    `SELECT p.item_id, p.name, p.name_key, p.quantity, p.section, p.bought_at,
            to_char(p.bought_on, 'YYYY-MM-DD') AS bought_on
     FROM purchases p JOIN lists l ON l.id = p.list_id JOIN users u ON u.id = l.user_id
     WHERE u.email = $1 ORDER BY p.id`,
    [email],
  )
  return rows.map((row) => ({
    itemId: row.item_id,
    name: row.name,
    nameKey: row.name_key,
    quantity: row.quantity,
    section: row.section,
    boughtAt: new Date(row.bought_at).toISOString(),
    boughtOn: row.bought_on,
  }))
}

/** The item of an answer, when it is still in the list. */
function listed({ body }: { body: UpdateItemResponse }): Item {
  if (!body.item) throw new Error('it is no longer in the list')
  return body.item
}

/** The app with one account (and others on demand), and what each does with its list. */
async function setup(start?: number) {
  const test = await makeTestApp({ start })

  async function account(email: string) {
    const cookie = await test.register(email)
    const call = async <T>(method: string, path: string, body?: unknown, headers = {}) => {
      const res = await test.app.request(
        `/api${path}`,
        jsonInit(method, body, { cookie, ...headers }),
      )
      const text = await res.text()
      return { status: res.status, body: (text ? JSON.parse(text) : null) as T }
    }
    const add = async (entry: AddItemInput): Promise<Item> => {
      const res = await call<AddItemsResponse>('POST', '/items', { items: [entry] })
      const item = res.body.results[0]?.item
      if (!item) throw new Error(`adding failed with ${res.status}`)
      return item
    }
    const update = (id: string, body: UpdateItemBody, headers: Record<string, string> = {}) =>
      call<UpdateItemResponse>('PATCH', `/items/${id}`, body, headers)
    return {
      call,
      add,
      update,
      /** Marks as bought, or back to pending, as the app does: with the moment of the tap. */
      mark: (id: string, at: number, bought = true) => update(id, { bought, at: iso(at) }),
      remove: (id: string) => call('DELETE', `/items/${id}`),
      clear: (scope: 'bought' | 'all') => call('POST', '/list/clear', { scope }),
      /** «Deshacer» of what was removed: the item as the app had it. */
      restore: ({ updatedAt: _updatedAt, ...item }: Item) => add(item),
      list: (headers: Record<string, string> = {}) =>
        call<ListSnapshot>('GET', '/list', undefined, headers),
      purchases: () => purchasesOf(test.sql, email),
    }
  }

  return { ...test, account, ana: await account(TEST_EMAIL) }
}

describe('marking as bought', () => {
  it('keeps the purchase, with all of the item and the moment of the tap', async () => {
    const { ana, clock } = await setup()
    const item = await ana.add({ name: 'Plátanos', quantity: '6', section: 'produce' })
    clock.now += 5 * HOUR
    const tap = clock.now - 3 * HOUR

    const res = await ana.mark(item.id, tap)
    expect(res.body.item).toMatchObject({ boughtAt: iso(tap), updatedAt: iso(clock.now) })
    expect(await ana.purchases()).toEqual([
      {
        itemId: item.id,
        name: 'Plátanos',
        nameKey: itemKey('Plátanos'),
        quantity: '6',
        section: 'produce',
        boughtAt: iso(tap),
        boughtOn: '2026-12-05',
      },
    ])
  })

  it('keeps the item as the same change leaves it', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Pan', section: 'aisles' })
    await ana.update(id, {
      name: 'Queso fresco',
      quantity: '2',
      section: 'dairy',
      bought: true,
      at: iso(clock.now),
    })
    expect(await ana.purchases()).toMatchObject([
      { name: 'Queso fresco', nameKey: itemKey('Queso fresco'), quantity: '2', section: 'dairy' },
    ])
  })

  it.each([
    ['a tap in the future', '2030-01-01T00:00:00.000Z'],
    ['an older app, which does not say when', undefined],
  ])('is now for %s', async (_, at) => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Pan' })
    clock.now += HOUR
    const res = await ana.update(id, { bought: true, at })
    expect(res.body.item?.boughtAt).toBe(iso(clock.now))
    expect(await ana.purchases()).toMatchObject([
      { boughtAt: iso(clock.now), boughtOn: '2026-12-05' },
    ])
  })

  it('refuses a moment that is not a date, and changes nothing', async () => {
    const { ana } = await setup()
    const { id } = await ana.add({ name: 'Pan' })
    const res = await ana.call<ApiErrorBody>('PATCH', `/items/${id}`, { bought: true, at: 'ayer' })
    expect(res).toMatchObject({ status: 400, body: { code: 'bad_request' } })
    expect((await ana.list()).body.items).toMatchObject([{ boughtAt: null }])
    expect(await ana.purchases()).toEqual([])
  })
})

describe('what does not make another purchase', () => {
  it('marking what is already bought, or sending the same change again', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const tap = clock.now
    await ana.mark(id, tap)
    const once = await ana.purchases()
    expect(once).toHaveLength(1)

    clock.now += MINUTE
    await ana.mark(id, tap)
    const again = await ana.mark(id, clock.now)
    expect(again.body.item?.boughtAt).toBe(iso(tap))
    expect(await ana.purchases()).toEqual(once)
  })

  it('a retry that arrives when the item is already pending again', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const tap = clock.now
    await ana.mark(id, tap)
    const once = await ana.purchases()

    // The answer was lost; meanwhile, Claude adds it again.
    clock.now += MINUTE
    expect(await ana.add({ name: 'leche' })).toMatchObject({ id, boughtAt: null })
    const retry = await ana.mark(id, tap)
    expect(retry.body.item?.boughtAt).toBe(iso(tap))
    expect(await ana.purchases()).toEqual(once)
  })

  it('nor when the clock of the phone runs ahead', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    // The first time it is cut to now; the retry arrives when it is no longer the future.
    const tap = clock.now + 2 * SECOND
    await ana.mark(id, tap)
    const once = await ana.purchases()
    expect(once).toMatchObject([{ boughtAt: iso(clock.now) }])

    clock.now += MINUTE
    await ana.add({ name: 'Leche' })
    expect((await ana.mark(id, tap)).body.item?.boughtAt).toBe(iso(tap))
    expect(await ana.purchases()).toEqual(once)

    clock.now += MINUTE
    await ana.mark(id, clock.now, false)
    expect(await ana.purchases()).toEqual([])
  })

  it.each([
    ['removing it', 'remove'],
    ['«Quitar comprados»', 'bought'],
    ['«Vaciar la lista»', 'all'],
  ] as const)('«Deshacer» of %s; and unmarking then still takes it back', async (_, how) => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', quantity: '2' })
    const item = listed(await ana.mark(id, clock.now))
    const once = await ana.purchases()
    expect(once).toHaveLength(1)

    clock.now += MINUTE
    await (how === 'remove' ? ana.remove(id) : ana.clear(how))
    expect((await ana.list()).body.items).toEqual([])
    clock.now += SECOND
    expect(await ana.restore(item)).toMatchObject({ id, boughtAt: item.boughtAt })
    expect(await ana.purchases()).toEqual(once)

    clock.now += HOUR
    await ana.mark(id, clock.now, false)
    expect(await ana.purchases()).toEqual([])
  })

  it('«Deshacer» with a clock that runs ahead: what goes is the last purchase', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    await ana.mark(id, clock.now)
    const first = await ana.purchases()
    clock.now += 2 * HOUR
    await ana.add({ name: 'Leche' })

    // The phone is ten minutes ahead: the server cuts the time to its own.
    const tap = clock.now + 10 * MINUTE
    const item = listed(await ana.mark(id, tap))
    expect(item.boughtAt).toBe(iso(clock.now))
    const both = await ana.purchases()
    expect(both).toHaveLength(2)

    // Removed before the answer arrived, it comes back with the time of the phone.
    clock.now += 11 * MINUTE
    await ana.remove(id)
    expect(await ana.restore({ ...item, boughtAt: iso(tap) })).toMatchObject({ boughtAt: iso(tap) })
    expect(await ana.purchases()).toEqual(both)

    await ana.update(id, { quantity: '3', at: iso(clock.now) })
    expect((await ana.purchases()).map((purchase) => purchase.quantity)).toEqual(['', '3'])
    await ana.mark(id, clock.now, false)
    expect(await ana.purchases()).toEqual(first)
  })
})

describe('back to pending', () => {
  it.each([
    ['at 11:59:59 it was a mistake: the purchase goes', 12 * HOUR - SECOND, 0],
    ['at 12:00:00 it is needed again: the purchase stays', 12 * HOUR, 1],
  ])('%s', async (_, elapsed, left) => {
    const { ana, clock } = await setup()
    const byTap = await ana.add({ name: 'Leche' })
    const byArrival = await ana.add({ name: 'Pan' })
    const tap = clock.now
    await ana.mark(byTap.id, tap)
    await ana.mark(byArrival.id, tap)
    const [leche, pan] = await ana.purchases()

    // What counts is when it was tapped, not when it arrives.
    clock.now = tap + 20 * HOUR
    const res = await ana.mark(byTap.id, tap + elapsed, false)
    expect(res.body.item?.boughtAt).toBeNull()
    expect(await ana.purchases()).toEqual(left ? [leche, pan] : [pan])

    // An older app does not say when: it is when it arrives.
    clock.now = tap + elapsed
    await ana.update(byArrival.id, { bought: false })
    expect(await ana.purchases()).toEqual(left ? [leche, pan] : [])
  })

  it('leaves no purchase when both taps were made without signal and arrive later', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const tap = clock.now
    clock.now += 13 * HOUR
    await ana.mark(id, tap)
    expect(await ana.purchases()).toHaveLength(1)
    await ana.mark(id, tap + MINUTE, false)
    expect(await ana.purchases()).toEqual([])
  })

  it('takes back only the last purchase of the item', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    await ana.mark(id, clock.now)
    const first = await ana.purchases()
    clock.now += HOUR
    await ana.add({ name: 'Leche' })
    await ana.mark(id, clock.now)
    expect(await ana.purchases()).toHaveLength(2)

    clock.now += HOUR
    await ana.mark(id, clock.now, false)
    expect(await ana.purchases()).toEqual(first)
  })
})

describe('a change made before the purchase, that arrives after it', () => {
  it('unmarking does not take back what was bought since from elsewhere', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const tap = clock.now
    await ana.mark(id, tap)

    // Needed again: one phone unmarks it without signal, and another one adds
    // it, buys it, and is the first to arrive.
    const unmarked = tap + 13 * HOUR
    clock.now = unmarked + 30 * MINUTE
    await ana.add({ name: 'Leche' })
    await ana.mark(id, clock.now)
    const both = await ana.purchases()
    expect(both).toHaveLength(2)

    clock.now += 30 * MINUTE
    const res = await ana.mark(id, unmarked, false)
    expect(res.body.item?.boughtAt).toBeNull()
    expect(await ana.purchases()).toEqual(both)
  })

  it.each([
    ['takes it back with a clock five minutes behind', 5 * MINUTE, 0],
    ['leaves it from there on', 5 * MINUTE + SECOND, 1],
  ])('unmarking %s', async (_, behind, left) => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    // Marked with the time of the server, as Claude does.
    await ana.update(id, { bought: true })
    await ana.mark(id, clock.now - behind, false)
    expect(await ana.purchases()).toHaveLength(left)
  })

  it('editing is what was bought', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const edited = clock.now
    clock.now += HOUR
    await ana.update(id, { bought: true })
    clock.now += HOUR
    await ana.update(id, { quantity: '2', at: iso(edited) })
    expect(await ana.purchases()).toMatchObject([{ quantity: '2' }])
  })
})

describe('which purchase is the one of a bought item', () => {
  it('is the one with its time, even if there is a later one', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const tap = clock.now
    await ana.mark(id, tap)
    clock.now += HOUR
    await ana.add({ name: 'Leche' })
    await ana.mark(id, clock.now)
    const [, second] = await ana.purchases()
    clock.now += HOUR
    await ana.add({ name: 'Leche' })

    // The first change, sent again, brings the first time back.
    expect((await ana.mark(id, tap)).body.item?.boughtAt).toBe(iso(tap))
    expect(await ana.purchases()).toHaveLength(2)
    await ana.mark(id, clock.now, false)
    expect(await ana.purchases()).toEqual([second])
  })

  it('gives the 12 hours its own time, not the one «Deshacer» brought', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const tap = clock.now
    const item = listed(await ana.mark(id, tap))
    const once = await ana.purchases()
    clock.now += HOUR
    await ana.remove(id)
    await ana.restore({ ...item, boughtAt: iso(tap + 10 * MINUTE) })

    clock.now = tap + 12 * HOUR
    await ana.mark(id, clock.now, false)
    expect(await ana.purchases()).toEqual(once)
  })
})

describe('editing what is bought', () => {
  it.each([
    ['the name', { name: 'Leche de avena' }],
    ['the quantity', { quantity: '3' }],
    ['the section', { section: 'aisles' }],
  ] as const)('corrects %s of its purchase for 12 hours, and never its date', async (_, patch) => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', quantity: '1', section: 'dairy' })
    const tap = clock.now
    await ana.mark(id, tap)
    const [purchase] = await ana.purchases()

    clock.now = tap + 20 * HOUR
    await ana.update(id, { ...patch, at: iso(tap + 12 * HOUR - SECOND) })
    const corrected = {
      ...purchase,
      ...patch,
      ...('name' in patch && { nameKey: itemKey(patch.name) }),
    }
    expect(corrected).not.toEqual(purchase)
    expect(await ana.purchases()).toEqual([corrected])
  })

  it('leaves the history alone after 12 hours', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', quantity: '1', section: 'dairy' })
    const tap = clock.now
    await ana.mark(id, tap)
    const before = await ana.purchases()

    clock.now = tap + 20 * HOUR
    const at = iso(tap + 12 * HOUR)
    const patch = { name: 'Leche de avena', quantity: '3', section: 'aisles' } as const
    const res = await ana.update(id, { ...patch, at })
    expect(res.body.item).toMatchObject(patch)
    expect(await ana.purchases()).toEqual(before)
  })

  it('touches nothing when nothing changes', async () => {
    const { ana, sql, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', section: 'dairy' })
    const { revision } = (await ana.mark(id, clock.now)).body
    await sql.query("UPDATE purchases SET quantity = 'intacta'")

    const same = { name: 'Leche', quantity: '', section: 'dairy', bought: true } as const
    expect((await ana.update(id, { ...same, at: iso(clock.now) })).body.revision).toBe(revision)
    expect((await ana.update(id, { at: iso(clock.now) })).body.revision).toBe(revision)
    expect(await ana.purchases()).toMatchObject([{ quantity: 'intacta' }])
  })

  it('does not reach what was bought before, once the item is pending again', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    await ana.mark(id, clock.now)
    const before = await ana.purchases()
    clock.now += MINUTE
    await ana.add({ name: 'Leche' })
    await ana.update(id, { name: 'Leche de avena', quantity: '2', at: iso(clock.now) })
    expect(await ana.purchases()).toEqual(before)
  })
})

describe('what does not touch the history', () => {
  it('adding it again; and marking it then is a second purchase', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', quantity: '1' })
    await ana.mark(id, clock.now)
    const first = await ana.purchases()

    clock.now += MINUTE
    expect(await ana.add({ name: 'leches', quantity: '2' })).toMatchObject({ id, boughtAt: null })
    expect(await ana.purchases()).toEqual(first)

    clock.now += MINUTE
    await ana.mark(id, clock.now)
    expect(await ana.purchases()).toEqual([
      ...first,
      { ...first[0], quantity: '2', boughtAt: iso(clock.now) },
    ])
  })

  it('removing it, «Quitar comprados» and «Vaciar la lista»', async () => {
    const { ana, clock } = await setup()
    const leche = await ana.add({ name: 'Leche' })
    const pan = await ana.add({ name: 'Pan' })
    for (const { id } of [leche, pan]) await ana.mark(id, clock.now)
    const all = await ana.purchases()
    expect(all).toHaveLength(2)

    clock.now += MINUTE
    await ana.remove(leche.id)
    expect(await ana.purchases()).toEqual(all)
    await ana.clear('bought')
    expect((await ana.list()).body.items).toEqual([])
    expect(await ana.purchases()).toEqual(all)

    // The same name, another item: it counts apart.
    const again = await ana.add({ name: 'Pan' })
    expect(again.id).not.toBe(pan.id)
    await ana.mark(again.id, clock.now)
    const last = await ana.purchases()
    expect(last).toHaveLength(3)
    await ana.clear('all')
    expect(await ana.purchases()).toEqual(last)
  })
})

// Someone removed it while the phone had no signal: the app says how it left it.
describe('an item that is no longer in the list', () => {
  type Account = Awaited<ReturnType<typeof setup>>['ana']
  type Seen = NonNullable<UpdateItemBody['item']>

  const LECHE = { name: 'Leche', quantity: '2', section: 'dairy', boughtAt: null } as const

  /** Marks it as the app does, with the item as it is left on the screen. */
  const markGone = (who: Account, id: string, at: number, seen: Seen = LECHE) =>
    who.update(id, { bought: true, at: iso(at), item: { ...seen, boughtAt: iso(at) } })

  /** Back to pending at `at`: the app says when it had been bought. */
  const unmarkGone = (who: Account, id: string, boughtAt: number, at: number) =>
    who.update(id, { bought: false, at: iso(at), item: { ...LECHE, boughtAt: iso(boughtAt) } })

  /** Any other change of what was bought at `boughtAt` (null: it was pending). */
  const editGone = (
    who: Account,
    id: string,
    at: number,
    patch: { name?: string; quantity?: string; section?: 'aisles' },
    boughtAt: number | null,
  ) =>
    who.update(id, {
      ...patch,
      at: iso(at),
      item: { ...LECHE, ...patch, boughtAt: boughtAt === null ? null : iso(boughtAt) },
    })

  /** An account whose «Leche» is already gone, never bought. */
  async function removed(start?: number) {
    const test = await setup(start)
    const { id } = await test.ana.add({ name: 'Leche', quantity: '1', section: 'dairy' })
    await test.ana.remove(id)
    return { ...test, id }
  }

  it.each([
    ['removing it', 'remove'],
    ['«Vaciar la lista»', 'all'],
  ] as const)('keeps its purchase after %s, and nothing else changes', async (_, how) => {
    const { ana, sql, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', section: 'dairy' })
    const tap = clock.now + HOUR
    clock.now += 5 * HOUR
    await (how === 'remove' ? ana.remove(id) : ana.clear(how))
    const before = (await ana.list()).body
    expect(before.items).toEqual([])
    const products = await sql.query('SELECT * FROM products')

    const seen = { ...LECHE, name: 'Leche de avena', section: 'aisles' } as const
    const res = await markGone(ana, id, tap, seen)
    expect(res).toEqual({
      status: 200,
      body: { revision: before.revision, item: null, changed: false },
    })
    expect(await ana.purchases()).toEqual([
      {
        itemId: id,
        name: 'Leche de avena',
        nameKey: itemKey('Leche de avena'),
        quantity: '2',
        section: 'aisles',
        boughtAt: iso(tap),
        boughtOn: '2026-12-05',
      },
    ])
    expect((await ana.list()).body).toEqual(before)
    expect(await sql.query('SELECT * FROM products')).toEqual(products)

    // What comes behind in the queue still corrects it.
    await editGone(ana, id, tap + MINUTE, { quantity: '3' }, tap)
    expect(await ana.purchases()).toMatchObject([{ quantity: '3', boughtAt: iso(tap) }])
    await unmarkGone(ana, id, tap, tap + 2 * MINUTE)
    expect(await ana.purchases()).toEqual([])
  })

  it('counts it on the day of the tap in the time zone of the list', async () => {
    const lastNight = Date.parse('2026-12-01T02:30:00.000Z')
    const { ana, clock, id } = await removed(lastNight)
    await ana.list({ [TIME_ZONE_HEADER]: 'America/New_York' })
    clock.now += 30 * HOUR
    await markGone(ana, id, lastNight)
    expect(await ana.purchases()).toMatchObject([
      { boughtAt: iso(lastNight), boughtOn: '2026-11-30' },
    ])
  })

  it('without the moment of the tap, it is now', async () => {
    const { ana, clock, id } = await removed()
    clock.now += HOUR
    await ana.update(id, { bought: true, item: LECHE })
    expect(await ana.purchases()).toMatchObject([{ boughtAt: iso(clock.now) }])
  })

  it('a retry does not make another purchase', async () => {
    const { ana, clock, id } = await removed()
    const tap = clock.now
    await markGone(ana, id, tap)
    const once = await ana.purchases()
    expect(once).toHaveLength(1)
    clock.now += 20 * HOUR
    expect((await markGone(ana, id, tap)).body.item).toBeNull()
    expect(await ana.purchases()).toEqual(once)
  })

  it('nor does one with the clock of the phone far ahead, which is never the future', async () => {
    const { ana, clock, id } = await removed()
    const tap = clock.now + 24 * HOUR
    await markGone(ana, id, tap)
    const once = await ana.purchases()
    expect(once).toMatchObject([{ boughtAt: iso(clock.now) }])
    // By now its time is not cut, and it is more than 12 hours from the first one.
    clock.now += 30 * HOUR
    await markGone(ana, id, tap)
    expect(await ana.purchases()).toEqual(once)
  })

  it('nor does one of a change that arrived while it was still in the list', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const tap = clock.now
    await ana.mark(id, tap)
    const once = await ana.purchases()
    clock.now += 20 * HOUR
    await ana.remove(id)
    await markGone(ana, id, tap)
    expect(await ana.purchases()).toEqual(once)
  })

  it.each([
    ['11:59:59 after the other one is the same', 12 * HOUR - SECOND, 1],
    ['12:00:00 after is another', 12 * HOUR, 2],
    ['11:59:59 before is the same', -(12 * HOUR - SECOND), 1],
    ['12:00:00 before is another', -12 * HOUR, 2],
  ])('marked from elsewhere too: %s', async (_, elapsed, count) => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', quantity: '1' })
    clock.now += 24 * HOUR
    const elsewhere = clock.now
    await ana.update(id, { bought: true })
    await ana.remove(id)
    const [first] = await ana.purchases()

    clock.now += 24 * HOUR
    await markGone(ana, id, elsewhere + elapsed)
    const all = await ana.purchases()
    expect(all).toHaveLength(count)
    expect(all[0]).toEqual(first)
    if (count === 2) {
      expect(all[1]).toMatchObject({ quantity: '2', boughtAt: iso(elsewhere + elapsed) })
    }
  })

  it('the purchase of another item with that name is not its own', async () => {
    const { ana, clock, id } = await removed()
    const again = await ana.add({ name: 'Leche' })
    await ana.mark(again.id, clock.now)
    await markGone(ana, id, clock.now)
    expect(await ana.purchases()).toMatchObject([{ itemId: again.id }, { itemId: id }])
  })

  it.each([
    ['at 11:59:59 takes the purchase back', 12 * HOUR - SECOND, 0],
    ['at 12:00:00 leaves it', 12 * HOUR, 1],
    ['with a clock five minutes behind takes it back', -5 * MINUTE, 0],
    ['before that leaves it: it was about another one', -(5 * MINUTE + SECOND), 1],
  ])('unmarking %s', async (_, elapsed, left) => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    clock.now += HOUR
    const tap = clock.now
    await ana.mark(id, tap)
    await ana.remove(id)
    const { revision } = (await ana.list()).body

    clock.now += 24 * HOUR
    const res = await unmarkGone(ana, id, tap, tap + elapsed)
    expect(res).toEqual({ status: 200, body: { revision, item: null, changed: false } })
    expect(await ana.purchases()).toHaveLength(left)
  })

  it('unmarking it twice (a retry) leaves the purchase before it', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const morning = clock.now
    await ana.mark(id, morning)
    const first = await ana.purchases()
    await ana.add({ name: 'Leche' })
    clock.now += 8 * HOUR
    const evening = clock.now
    await ana.mark(id, evening)
    expect(await ana.purchases()).toHaveLength(2)
    await ana.remove(id)

    for (let send = 0; send < 2; send++) {
      await unmarkGone(ana, id, evening, evening + MINUTE)
      expect(await ana.purchases()).toEqual(first)
    }
  })

  it('unmarking what did not count, for being near another one, leaves that one', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    await ana.mark(id, clock.now)
    await ana.remove(id)
    const claude = await ana.purchases()
    clock.now += HOUR
    await markGone(ana, id, clock.now)
    await unmarkGone(ana, id, clock.now, clock.now + MINUTE)
    expect(await ana.purchases()).toEqual(claude)
  })

  it('takes back one marked with a clock that runs ahead', async () => {
    const { ana, clock, id } = await removed()
    const tap = clock.now + 24 * HOUR
    await markGone(ana, id, tap)
    expect(await ana.purchases()).toHaveLength(1)
    await unmarkGone(ana, id, tap, tap + MINUTE)
    expect(await ana.purchases()).toEqual([])
  })

  it('unmarking it takes the purchase back too if it was added again meanwhile', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche' })
    const tap = clock.now
    await ana.mark(id, tap)
    clock.now += HOUR
    // Pending again, with the same id.
    expect(await ana.add({ name: 'Leche' })).toMatchObject({ id, boughtAt: null })
    const { revision } = (await ana.list()).body
    const res = await unmarkGone(ana, id, tap, tap + MINUTE)
    expect(res.body).toMatchObject({ revision, changed: false, item: { id, boughtAt: null } })
    expect(await ana.purchases()).toEqual([])
  })

  it('unmarking what was never bought does nothing', async () => {
    const { ana, clock, id } = await removed()
    const res = await unmarkGone(ana, id, clock.now, clock.now)
    expect(res).toMatchObject({ status: 200, body: { item: null } })
    expect(await ana.purchases()).toEqual([])
  })

  it('editing it corrects its purchase for 12 hours, and never its date', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', quantity: '2', section: 'dairy' })
    const tap = clock.now
    await ana.mark(id, tap)
    await ana.remove(id)
    const [purchase] = await ana.purchases()
    const { revision } = (await ana.list()).body

    clock.now += 24 * HOUR
    const patch = { name: 'Leche de avena', quantity: '3', section: 'aisles' } as const
    await editGone(ana, id, tap + 12 * HOUR, patch, tap)
    expect(await ana.purchases()).toEqual([purchase])

    const res = await editGone(ana, id, tap + 12 * HOUR - SECOND, patch, tap)
    expect(res).toEqual({ status: 200, body: { revision, item: null, changed: false } })
    expect(await ana.purchases()).toEqual([
      { ...purchase, ...patch, nameKey: itemKey('Leche de avena') },
    ])
  })

  it('editing it while pending does nothing, not even to what was bought before', async () => {
    const { ana, clock } = await setup()
    const { id } = await ana.add({ name: 'Leche', quantity: '1' })
    await ana.mark(id, clock.now)
    const before = await ana.purchases()
    clock.now += MINUTE
    await ana.add({ name: 'Leche' })
    await ana.remove(id)
    const res = await editGone(ana, id, clock.now, { quantity: '3' }, null)
    expect(res).toMatchObject({ status: 200, body: { item: null } })
    expect(await ana.purchases()).toEqual(before)
  })

  it('leaves alone the same name added again: it is another item', async () => {
    const { ana, clock, id } = await removed()
    const again = await ana.add({ name: 'Leche', quantity: '1' })
    expect(again.id).not.toBe(id)
    const before = (await ana.list()).body
    clock.now += HOUR

    await markGone(ana, id, clock.now)
    expect(await ana.purchases()).toMatchObject([{ itemId: id, quantity: '2' }])
    // Nor is its name taken for a change of the one that is gone.
    const renamed = await editGone(ana, id, clock.now, { name: 'Leche' }, clock.now)
    expect(renamed).toMatchObject({ status: 200, body: { item: null } })
    await unmarkGone(ana, id, clock.now, clock.now)
    expect(await ana.purchases()).toEqual([])
    expect((await ana.list()).body).toEqual(before)
  })

  it('is a 404 without `item`, as in an older app, and keeps no purchase', async () => {
    const { ana, clock, id } = await removed()
    const body = { bought: true, at: iso(clock.now) }
    const res = await ana.call<ApiErrorBody>('PATCH', `/items/${id}`, body)
    expect(res).toMatchObject({ status: 404, body: { code: 'not_found' } })
    expect(await ana.purchases()).toEqual([])
  })

  it('the id of another account is the same as one that does not exist', async () => {
    const { ana, account, clock } = await setup()
    const beto = await account(OTHER_EMAIL)
    const { id } = await ana.add({ name: 'Leche', quantity: '1' })
    const tap = clock.now
    await ana.mark(id, tap)
    const list = (await ana.list()).body
    const purchases = await ana.purchases()
    clock.now += HOUR

    /** Everything Beto can say of an id: the answers, and the purchase it leaves. */
    const tryAll = async (target: string) => {
      const answers = [
        await editGone(beto, target, tap, { quantity: '9' }, tap),
        await unmarkGone(beto, target, tap, tap),
        await markGone(beto, target, tap),
      ]
      const kept = await beto.purchases()
      expect(kept).toMatchObject([{ itemId: target, quantity: '2' }])
      answers.push(await unmarkGone(beto, target, tap, tap + MINUTE))
      expect(await beto.purchases()).toEqual([])
      return answers
    }
    expect(await tryAll(id)).toEqual(await tryAll(randomUUID()))
    expect((await beto.list()).body).toEqual({ revision: 0, items: [] })
    expect((await ana.list()).body).toEqual(list)
    expect(await ana.purchases()).toEqual(purchases)
  })
})

describe('the time zone', () => {
  const NEW_YORK = { [TIME_ZONE_HEADER]: 'America/New_York' }
  const TOKYO = { [TIME_ZONE_HEADER]: 'Asia/Tokyo' }
  /** The last night of November in New York; in UTC it is already December. */
  const LAST_NIGHT = Date.parse('2026-12-01T02:30:00.000Z')

  /** The zone each list has kept. */
  async function savedZones(sql: Sql) {
    const lists = await sql.query<{ time_zone: string | null }>('SELECT time_zone FROM lists')
    return lists.map((list) => list.time_zone)
  }

  it('counts the last night of the month in that month, west of UTC', async () => {
    const { ana, sql } = await setup(LAST_NIGHT)
    const { id } = await ana.add({ name: 'Leche' })
    await ana.update(id, { bought: true, at: iso(LAST_NIGHT) }, NEW_YORK)
    expect(await savedZones(sql)).toEqual(['America/New_York'])
    expect(await ana.purchases()).toMatchObject([
      { boughtAt: iso(LAST_NIGHT), boughtOn: '2026-11-30' },
    ])
  })

  it('takes the day of the tap, not the day it arrives', async () => {
    const { ana, clock } = await setup(LAST_NIGHT)
    const { id } = await ana.add({ name: 'Leche' })
    clock.now += 30 * HOUR
    await ana.update(id, { bought: true, at: iso(LAST_NIGHT) }, NEW_YORK)
    expect(await ana.purchases()).toMatchObject([{ boughtOn: '2026-11-30' }])
  })

  it.each([
    ['no zone', undefined],
    ['an invented one', 'Foo/Bar'],
    ['an offset', '-05:00'],
  ])('is UTC with %s, and nobody notices', async (_, zone) => {
    const { ana, sql } = await setup(LAST_NIGHT)
    const headers: Record<string, string> = zone ? { [TIME_ZONE_HEADER]: zone } : {}
    const { id } = await ana.add({ name: 'Leche' })
    expect((await ana.list(headers)).status).toBe(200)
    const res = await ana.update(id, { bought: true, at: iso(LAST_NIGHT) }, headers)
    expect(res.status).toBe(200)
    expect(await savedZones(sql)).toEqual([null])
    expect(await ana.purchases()).toMatchObject([{ boughtOn: '2026-12-01' }])
  })

  it('stays as it was when the next one is missing or not valid', async () => {
    const { ana, sql } = await setup(LAST_NIGHT)
    const { id } = await ana.add({ name: 'Leche' })
    await ana.list(NEW_YORK)
    await ana.list({ [TIME_ZONE_HEADER]: 'Foo/Bar' })
    await ana.mark(id, LAST_NIGHT)
    expect(await savedZones(sql)).toEqual(['America/New_York'])
    expect(await ana.purchases()).toMatchObject([{ boughtOn: '2026-11-30' }])
  })

  it('moves what was counted in UTC to its day the first time, and only then', async () => {
    const { ana, account, sql, clock } = await setup(LAST_NIGHT)
    const beto = await account(OTHER_EMAIL)
    const leche = await ana.add({ name: 'Leche' })
    const pan = await ana.add({ name: 'Pan' })
    const arroz = await beto.add({ name: 'Arroz' })
    await ana.mark(leche.id, LAST_NIGHT)
    await beto.mark(arroz.id, LAST_NIGHT)
    clock.now += 12 * HOUR
    await ana.mark(pan.id, clock.now)
    const days = async () => (await ana.purchases()).map((purchase) => purchase.boughtOn)
    expect(await days()).toEqual(['2026-12-01', '2026-12-01'])

    await ana.list(NEW_YORK)
    expect(await days()).toEqual(['2026-11-30', '2026-12-01'])
    // Only the list that said its zone.
    expect(await beto.purchases()).toMatchObject([{ boughtOn: '2026-12-01' }])

    // Travelling changes the days to come, not the ones that went by.
    await ana.list(TOKYO)
    expect((await savedZones(sql)).sort()).toEqual(['Asia/Tokyo', null])
    expect(await days()).toEqual(['2026-11-30', '2026-12-01'])
    const cafe = await ana.add({ name: 'Café' })
    clock.now = Date.parse('2026-12-01T16:00:00.000Z')
    await ana.mark(cafe.id, clock.now)
    expect(await days()).toEqual(['2026-11-30', '2026-12-01', '2026-12-02'])
  })

  it('does not count as a change of the list', async () => {
    const { ana, sql } = await setup()
    await ana.add({ name: 'Leche' })
    const { revision } = (await ana.list()).body
    const same = await ana.list({ 'if-none-match': `"${revision}"`, ...NEW_YORK })
    expect(same.status).toBe(304)
    expect(await savedZones(sql)).toEqual(['America/New_York'])
    expect((await ana.list()).body.revision).toBe(revision)
  })

  it('neither writes nor locks the list while the zone is the same', async () => {
    const { ana, sql } = await setup()
    // xmin changes when the row is written, and xmax when it is locked.
    const row = () => sql.query('SELECT xmin::text, xmax::text FROM lists')
    const poll = (headers: Record<string, string>) =>
      ana.list({ 'if-none-match': '"0"', ...headers })
    const before = await row()
    await poll(NEW_YORK)
    const saved = await row()
    expect(saved).not.toEqual(before)
    await poll(NEW_YORK)
    expect(await row()).toEqual(saved)
  })
})

describe('the limit of purchases', () => {
  it('forgets the ones bought longest ago, only in that list', async () => {
    const { ana, account, sql, clock } = await setup()
    const beto = await account(OTHER_EMAIL)
    // The first one kept is the last one bought: what counts is when it was bought.
    const fill = (email: string, count: number, since: number) =>
      sql.query(
        `INSERT INTO purchases
           (list_id, item_id, name, name_key, quantity, section, bought_at, bought_on, marked_at)
         SELECT l.id, gen_random_uuid(), 'Cosa ' || n, 'cosa ' || n, '', 'aisles',
                $3::timestamptz - n * interval '1 minute', '2026-01-01', $3::timestamptz
         FROM lists l JOIN users u ON u.id = l.user_id, generate_series(1, $2::int) AS n
         WHERE u.email = $1`,
        [email, count, iso(since)],
      )
    await fill(TEST_EMAIL, MAX_PURCHASES_PER_LIST, clock.now)
    await fill(OTHER_EMAIL, 1, Date.UTC(2020, 0, 1))
    const names = async () => new Set((await ana.purchases()).map((purchase) => purchase.name))
    expect((await names()).has(`Cosa ${MAX_PURCHASES_PER_LIST}`)).toBe(true)

    const { id } = await ana.add({ name: 'Leche' })
    await ana.mark(id, clock.now)
    const kept = await names()
    expect(kept.size).toBe(MAX_PURCHASES_PER_LIST)
    expect(kept.has('Leche')).toBe(true)
    expect(kept.has('Cosa 1')).toBe(true)
    expect(kept.has(`Cosa ${MAX_PURCHASES_PER_LIST - 1}`)).toBe(true)
    expect(kept.has(`Cosa ${MAX_PURCHASES_PER_LIST}`)).toBe(false)

    // Claude marks by name: the same limit.
    await ana.add({ name: 'Pan' })
    const [list] = await sql.query<{ id: string }>(
      'SELECT l.id FROM lists l JOIN users u ON u.id = l.user_id WHERE u.email = $1',
      [TEST_EMAIL],
    )
    await new Lists(sql, () => clock.now).markByName(list?.id ?? '', ['Pan'], true)
    const then = await names()
    expect(then.size).toBe(MAX_PURCHASES_PER_LIST)
    expect(then.has('Pan')).toBe(true)
    expect(then.has(`Cosa ${MAX_PURCHASES_PER_LIST - 1}`)).toBe(false)

    // And what was marked without signal and is no longer in the list.
    const item = { name: 'Arroz', quantity: '', section: 'aisles', boughtAt: null } as const
    await ana.update(randomUUID(), { bought: true, at: iso(clock.now), item })
    const last = await names()
    expect(last.size).toBe(MAX_PURCHASES_PER_LIST)
    expect(last.has('Arroz')).toBe(true)
    expect(last.has(`Cosa ${MAX_PURCHASES_PER_LIST - 2}`)).toBe(false)
    expect(await beto.purchases()).toHaveLength(1)
  }, 30_000)
})

describe('two accounts', () => {
  it('what one does never touches the purchases of the other', async () => {
    const { ana, account, clock } = await setup()
    const beto = await account(OTHER_EMAIL)
    const leche = await ana.add({ name: 'Leche', quantity: '1' })
    const pan = await beto.add({ name: 'Pan' })
    await ana.mark(leche.id, clock.now)
    await beto.mark(pan.id, clock.now)
    const ofAna = await ana.purchases()
    expect(ofAna).toHaveLength(1)
    expect(await beto.purchases()).toMatchObject([{ itemId: pan.id, name: 'Pan' }])

    clock.now += MINUTE
    // The item of the other does not exist for him.
    for (const patch of [{ bought: true }, { bought: false }, { name: 'Agua', quantity: '9' }]) {
      const res = await beto.update(leche.id, { ...patch, at: iso(clock.now) })
      expect(res.status).toBe(404)
    }
    await beto.remove(leche.id)
    await beto.update(pan.id, { name: 'Pan integral', at: iso(clock.now) })
    expect(await beto.purchases()).toMatchObject([{ name: 'Pan integral' }])
    await beto.mark(pan.id, clock.now, false)
    expect(await beto.purchases()).toEqual([])
    await beto.clear('all')
    expect(await ana.purchases()).toEqual(ofAna)
  })

  it('not even when an item gets the id of one the other removed', async () => {
    const { ana, account, clock } = await setup()
    const beto = await account(OTHER_EMAIL)
    const id = randomUUID()
    const tap = clock.now
    await ana.add({ id, name: 'Leche' })
    await ana.mark(id, tap)
    await ana.remove(id)
    const ofAna = await ana.purchases()

    // Bought without a purchase of his own: there is nothing to correct or take back.
    expect(await beto.add({ id, name: 'Pan', boughtAt: iso(tap) })).toMatchObject({ id })
    await beto.update(id, { quantity: '2', at: iso(tap) })
    await beto.mark(id, tap, false)
    expect(await ana.purchases()).toEqual(ofAna)
    expect(await beto.purchases()).toEqual([])

    // The same item at the same moment is still a purchase of each.
    await beto.mark(id, tap)
    expect(await beto.purchases()).toMatchObject([{ itemId: id, name: 'Pan' }])
    expect(await ana.purchases()).toEqual(ofAna)
  })

  it('deleting an account deletes its purchases, and only those', async () => {
    const { ana, account, sql, clock } = await setup()
    const beto = await account(OTHER_EMAIL)
    for (const who of [ana, beto]) {
      const { id } = await who.add({ name: 'Leche' })
      await who.mark(id, clock.now)
    }
    const ofBeto = await beto.purchases()
    await sql.query('DELETE FROM users WHERE email = $1', [TEST_EMAIL])
    expect(await sql.query('SELECT count(*)::int AS n FROM purchases')).toEqual([{ n: 1 }])
    expect(ofBeto).toHaveLength(1)
    expect(await beto.purchases()).toEqual(ofBeto)
  })
})
