import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { type AddItemInput, addItemSchema, MAX_ITEMS_PER_LIST } from '../../shared/item'
import { makeTestApp } from '../test-helpers'
import { type ByNameResponse, Lists, type MarkOutcome } from './list'

const START = Date.UTC(2026, 11, 5, 12)
const MINUTE = 60_000
const ADD_MISSING = { addMissing: true }

interface PurchaseRow {
  item_id: string
  name: string
  quantity: string
  section: string
  bought_at: Date | string
  day: string
}

/** The lists of two accounts, straight through the domain, and what is kept of each. */
async function setup(start = START) {
  const { sql, clock, register } = await makeTestApp({ start })
  const lists = new Lists(sql, () => clock.now)

  async function account(email: string) {
    await register(email)
    const [list] = await sql.query<{ id: string }>(
      'SELECT l.id FROM lists l JOIN users u ON u.id = l.user_id WHERE u.email = $1',
      [email],
    )
    const listId = list?.id ?? ''
    return {
      listId,
      add: (...entries: AddItemInput[]) =>
        lists.addItems(
          listId,
          entries.map((entry) => addItemSchema.parse(entry)),
        ),
      buy: async (...refs: string[]) => {
        const marked = await lists.markByName(listId, refs, true, ADD_MISSING)
        if (marked === 'list_full') throw new Error('the list is full')
        return marked
      },
      snapshot: () => lists.snapshot(listId),
      items: async () =>
        (await lists.snapshot(listId)).items.map((item) => [
          item.name,
          item.quantity,
          item.boughtAt !== null,
        ]),
      purchases: async () => {
        const rows = await sql.query<PurchaseRow>(
          `SELECT item_id, name, quantity, section, bought_at,
                  to_char(bought_on, 'YYYY-MM-DD') AS day
           FROM purchases WHERE list_id = $1 ORDER BY id`,
          [listId],
        )
        return rows.map((row) => ({
          itemId: row.item_id,
          name: row.name,
          quantity: row.quantity,
          section: row.section,
          boughtAt: new Date(row.bought_at).toISOString(),
          day: row.day,
        }))
      },
      products: () =>
        sql.query<{ name: string; section: string; times_added: number }>(
          'SELECT name, section, times_added FROM products WHERE list_id = $1 ORDER BY name',
          [listId],
        ),
    }
  }

  const ana = await account('ana@example.com')
  return { sql, clock, lists, account, ana }
}

/** What each text did: the item it meant, or the candidates. */
function told({ results }: ByNameResponse<MarkOutcome>) {
  return results.map((result) => {
    if (result.outcome === 'not_found') return [result.ref, result.outcome]
    if (result.outcome === 'ambiguous') {
      return [result.ref, result.outcome, ...result.candidates.map((item) => item.name)]
    }
    return [result.ref, result.outcome, result.item.name]
  })
}

describe('markByName without addMissing', () => {
  it('leaves what is not in the list alone, also when it is false', async () => {
    const { lists, ana } = await setup()
    const { revision } = await ana.snapshot()
    for (const options of [undefined, {}, { addMissing: false }]) {
      const marked = await lists.markByName(ana.listId, ['café', '2 panes'], true, options)
      expect(marked).toEqual({
        revision,
        results: [
          { ref: 'café', outcome: 'not_found' },
          { ref: '2 panes', outcome: 'not_found' },
        ],
      })
    }
    expect(await ana.items()).toEqual([])
    expect(await ana.purchases()).toEqual([])
    expect(await ana.products()).toEqual([])
  })

  it('does not read quantities or commas, even of what is there', async () => {
    const { lists, ana } = await setup()
    await ana.add({ name: 'Café' }, { name: 'Pan' })
    const marked = await lists.markByName(ana.listId, ['2 cafés', 'café, pan'], true)
    expect(marked).toMatchObject({ results: [{ outcome: 'not_found' }, { outcome: 'not_found' }] })
    expect(await ana.purchases()).toEqual([])
  })

  it('adds nothing when it takes back to pending, whatever the option says', async () => {
    const { lists, ana } = await setup()
    await ana.add({ name: 'Leche' })
    await ana.buy('leche')
    const back = await lists.markByName(ana.listId, ['leche', '2 cafés'], false, ADD_MISSING)
    expect(back).toMatchObject({
      results: [
        { ref: 'leche', outcome: 'changed' },
        { ref: '2 cafés', outcome: 'not_found' },
      ],
    })
    expect(await ana.items()).toEqual([['Leche', '', false]])
    expect(await ana.purchases()).toEqual([])
  })
})

describe('markByName with addMissing', () => {
  it('adds it already bought, with its purchase on the day of the time zone of the list', async () => {
    // The last night of November in New York.
    const start = Date.parse('2026-12-01T02:30:00.000Z')
    const { lists, ana } = await setup(start)
    await lists.setTimeZone(ana.listId, 'America/New_York')
    const { revision } = await ana.snapshot()

    const marked = await ana.buy('café')
    expect(told(marked)).toEqual([['café', 'added', 'Café']])
    expect(marked.revision).toBe(revision + 1)

    const now = new Date(start).toISOString()
    const { items } = await ana.snapshot()
    expect(items).toEqual([
      {
        id: expect.any(String),
        name: 'Café',
        quantity: '',
        section: 'aisles',
        boughtAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ])
    expect(await ana.purchases()).toEqual([
      {
        itemId: items[0]?.id,
        name: 'Café',
        quantity: '',
        section: 'aisles',
        boughtAt: now,
        day: '2026-11-30',
      },
    ])
    expect(await ana.products()).toEqual([{ name: 'Café', section: 'aisles', times_added: 1 }])
  })

  it('reads the quantity in front of the name, also with a decimal comma', async () => {
    const { ana } = await setup()
    // A comma that separates nothing does not matter.
    expect(told(await ana.buy('2 cafés', '1,5 kg de queso', 'pan,'))).toEqual([
      ['2 cafés', 'added', 'Cafés'],
      ['1,5 kg de queso', 'added', 'Queso'],
      ['pan,', 'added', 'Pan'],
    ])
    const bought = [
      ['Cafés', '2'],
      ['Queso', '1,5 kg'],
      ['Pan', ''],
    ]
    expect(await ana.items()).toEqual(bought.map((entry) => [...entry, true]))
    expect((await ana.purchases()).map(({ name, quantity }) => [name, quantity])).toEqual(bought)
  })

  // Each one alone in the list: two of them would make a wrong match ambiguous, and hide it.
  it.each([
    'nothing',
    'Leche 2%',
    'Pilas AA 2',
    'Agua 1 galón',
    'Pan de molde',
    'Bolsas de basura',
    'Café',
    'Queso panela',
  ])('one text is one item, or nothing: it does not touch the list with %s', async (name) => {
    const { ana } = await setup()
    if (name !== 'nothing') await ana.add({ name })
    const before = await ana.snapshot()
    const products = await ana.products()
    const refs = [
      // Several, or one with something after a comma
      'arroz, 1 kg',
      'arroz, 1 galón',
      'huevos, una docena',
      'queso (panela, fresco)',
      'café, 2',
      '1,5 kg de queso, café',
      'café, arroz',
      'café\narroz',
      // A quantity of nothing
      '1 kg',
      'un galón',
      'una docena',
      'media docena',
      'un kilo y medio',
      '500g',
      '1 1/2 kg',
      'dos 2',
      '2 de',
      '2 kg de',
      '2 bolsas',
    ]
    const marked = await ana.buy(...refs)
    // Whole, as it came.
    expect(told(marked)).toEqual(refs.map((ref) => [ref, 'not_found']))
    expect(marked.revision).toBe(before.revision)
    expect(await ana.snapshot()).toEqual(before)
    expect(await ana.purchases()).toEqual([])
    expect(await ana.products()).toEqual(products)
  })

  it('adds the products that look like a quantity', async () => {
    const { ana } = await setup()
    await ana.buy('bolsas', 'media crema', 'half & half', '7up', '2 cartones de leche 2%')
    expect(await ana.items()).toEqual([
      ['Bolsas', '', true],
      ['Media crema', '', true],
      ['Half & half', '', true],
      ['7up', '', true],
      ['Leche 2%', '2 cartones', true],
    ])
    expect(await ana.purchases()).toHaveLength(5)
  })

  it('marks what is there in other words, and adds only the rest', async () => {
    const { ana } = await setup()
    await ana.add({ name: 'Tomate' }, { name: 'Café', quantity: '1' }, { name: 'Leche' })
    expect(told(await ana.buy('tomates', '2 cafés', '1 galón de leche', 'pan'))).toEqual([
      ['tomates', 'changed', 'Tomate'],
      ['2 cafés', 'changed', 'Café'],
      ['1 galón de leche', 'changed', 'Leche'],
      ['pan', 'added', 'Pan'],
    ])
    // What was there keeps its quantity.
    expect(await ana.items()).toEqual([
      ['Tomate', '', true],
      ['Café', '1', true],
      ['Leche', '', true],
      ['Pan', '', true],
    ])
    expect(await ana.purchases()).toHaveLength(4)
  })

  it('never adds a name that fits several, alone or with a quantity', async () => {
    const { ana } = await setup()
    await ana.add({ name: 'Queso Oaxaca' }, { name: 'Queso panela' })
    const { revision } = await ana.snapshot()
    const candidates = ['Queso Oaxaca', 'Queso panela']
    const marked = await ana.buy('queso', '2 quesos')
    expect(told(marked)).toEqual([
      ['queso', 'ambiguous', ...candidates],
      ['2 quesos', 'ambiguous', ...candidates],
    ])
    expect(marked.revision).toBe(revision)
    expect(await ana.purchases()).toEqual([])
  })

  // As above, each one alone in the list.
  it.each([
    ['Agua 1 galón', '1 galón'],
    ['Leche 2%', '2'],
    ['Pan de leche', 'pan, leche'],
    ['Bolsas de basura 2', '2 bolsas'],
  ])(
    'does not take for a part of «%s» a text that names no single item («%s»)',
    async (name, ref) => {
      const { ana } = await setup()
      await ana.add({ name })
      expect(told(await ana.buy(ref))).toEqual([[ref, 'not_found']])
      expect(await ana.items()).toEqual([[name, '', false]])
      expect(await ana.purchases()).toEqual([])
      // Its whole name, or its id, still means it.
      const { items } = await ana.snapshot()
      expect(told(await ana.buy(name.toUpperCase(), items[0]?.id ?? ''))).toEqual([
        [name.toUpperCase(), 'changed', name],
        [items[0]?.id, 'changed', name],
      ])
    },
  )

  it('says which ones a whole text fits, commas and all', async () => {
    const { ana } = await setup()
    await ana.add({ name: 'Leche' }, { name: 'Pan de leche' }, { name: 'Pan dulce de leche' })
    expect(told(await ana.buy('pan, leche'))).toEqual([
      ['pan, leche', 'ambiguous', 'Pan de leche', 'Pan dulce de leche'],
    ])
    expect(await ana.purchases()).toEqual([])
  })

  it('adds nothing for an id that is not there, or a text without letters', async () => {
    const { ana } = await setup()
    const { revision } = await ana.snapshot()
    const id = randomUUID()
    const refs = [id, id.toUpperCase(), `2 ${id}`, '¡!', ' ', '12', 'caf\u0000é']
    const marked = await ana.buy(...refs)
    expect(told(marked)).toEqual(refs.map((ref) => [ref, 'not_found']))
    expect(marked.revision).toBe(revision)
    expect(await ana.items()).toEqual([])
    expect(await ana.purchases()).toEqual([])
  })

  it('adds once what is named twice, in the same call or in another one', async () => {
    const { ana, clock } = await setup()
    const first = await ana.buy('2 cafés', 'Café', 'pan', 'panes')
    expect(told(first)).toEqual([
      ['2 cafés', 'added', 'Cafés'],
      ['Café', 'added', 'Cafés'],
      ['pan', 'added', 'Pan'],
      ['panes', 'added', 'Pan'],
    ])
    const items = await ana.items()
    const purchases = await ana.purchases()
    const products = await ana.products()
    expect(purchases).toHaveLength(items.length)

    clock.now += MINUTE
    const again = await ana.buy('2 cafés', 'Café', 'pan', 'panes')
    expect(new Set(again.results.map((result) => result.outcome))).toEqual(new Set(['unchanged']))
    expect(again.revision).toBe(first.revision)
    expect(await ana.items()).toEqual(items)
    expect(await ana.purchases()).toEqual(purchases)
    expect(await ana.products()).toEqual(products)
  })

  it('looks for each name in the list as it was: the order of the call does not matter', async () => {
    for (const refs of [
      ['café molido', 'café'],
      ['café', 'café molido'],
    ]) {
      const { ana } = await setup()
      const marked = await ana.buy(...refs)
      expect(marked.results.map((result) => result.outcome)).toEqual(['added', 'added'])
      expect((await ana.purchases()).map((purchase) => purchase.name).sort()).toEqual([
        'Café',
        'Café molido',
      ])
    }
  })

  it('goes to the section the list learned, and is remembered', async () => {
    const { lists, ana } = await setup()
    await ana.add({ name: 'Tortillas' })
    const [tortillas] = (await ana.snapshot()).items
    await lists.updateItem(ana.listId, tortillas?.id ?? '', { section: 'dairy' })
    await lists.clear(ana.listId, 'all')

    await ana.buy('tortilla', 'manzanas')
    expect((await ana.snapshot()).items.map((item) => [item.name, item.section])).toEqual([
      ['Tortilla', 'dairy'],
      ['Manzanas', 'produce'],
    ])
    expect((await ana.purchases()).map((purchase) => purchase.section)).toEqual([
      'dairy',
      'produce',
    ])
    expect(await ana.products()).toEqual([
      { name: 'Manzanas', section: 'produce', times_added: 1 },
      { name: 'Tortilla', section: 'dairy', times_added: 2 },
    ])
  })

  it('arrives after what was there, one after another, even if the clock went back', async () => {
    const { ana, clock } = await setup()
    await ana.add({ name: 'Leche' })
    clock.now -= MINUTE
    await ana.buy('pan', 'café')
    const { items } = await ana.snapshot()
    expect(items.map((item) => [item.name, Date.parse(item.createdAt) - START])).toEqual([
      ['Leche', 0],
      ['Pan', 1],
      ['Café', 2],
    ])
    // Bought when it was bought, all the same.
    expect(items[1]?.boughtAt).toBe(new Date(clock.now).toISOString())
  })

  it('changes nothing when it does not all fit, and still marks what is there', async () => {
    const { lists, ana } = await setup()
    await ana.add({ name: 'Leche' })
    for (let from = 1; from < MAX_ITEMS_PER_LIST - 1; from += 50) {
      const n = Math.min(50, MAX_ITEMS_PER_LIST - 1 - from)
      await ana.add(...Array.from({ length: n }, (_, i) => ({ name: `Cosa ${from + i}` })))
    }
    const before = await ana.snapshot()
    const products = await ana.products()
    expect(before.items).toHaveLength(MAX_ITEMS_PER_LIST - 1)

    // The first one fits; the second one does not.
    const refs = ['leche', 'pan', 'café']
    expect(await lists.markByName(ana.listId, refs, true, ADD_MISSING)).toBe('list_full')
    expect(await ana.snapshot()).toEqual(before)
    expect(await ana.purchases()).toEqual([])
    expect(await ana.products()).toEqual(products)

    expect(told(await ana.buy('leche', 'pan'))).toEqual([
      ['leche', 'changed', 'Leche'],
      ['pan', 'added', 'Pan'],
    ])
    expect(told(await ana.buy('cosa 1'))).toEqual([['cosa 1', 'changed', 'Cosa 1']])
    expect(await ana.purchases()).toHaveLength(3)
  })

  it('counts again what is added again after it was bought', async () => {
    const { ana, clock } = await setup()
    await ana.buy('café')
    clock.now += 7 * 24 * 60 * MINUTE
    expect(told(await ana.buy('café'))).toEqual([['café', 'unchanged', 'Café']])
    await ana.add({ name: 'Café' })
    expect(told(await ana.buy('café'))).toEqual([['café', 'changed', 'Café']])
    expect((await ana.purchases()).map((purchase) => purchase.day)).toEqual([
      '2026-12-05',
      '2026-12-12',
    ])
  })

  it('works on one account and never on the other', async () => {
    const { ana, account } = await setup()
    const beto = await account('beto@example.com')
    await ana.add({ name: 'Café' })
    const [cafe] = (await ana.snapshot()).items
    const before = await ana.snapshot()

    expect(told(await beto.buy('café', cafe?.id ?? ''))).toEqual([
      ['café', 'added', 'Café'],
      [cafe?.id, 'not_found'],
    ])
    expect(await ana.snapshot()).toEqual(before)
    expect(await ana.purchases()).toEqual([])
    expect(await beto.purchases()).toHaveLength(1)
  })
})
