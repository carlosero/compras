import { describe, expect, it } from 'vitest'
import type { Item } from '../../shared/item'
import type { Product } from '../../shared/products'
import {
  addInput,
  applyOp,
  applyResponse,
  describeAdd,
  groupList,
  inStep,
  type ListOp,
  nameTaken,
  rememberAdded,
  rememberCorrection,
} from './ops'

const T0 = '2026-12-05T12:00:00.000Z'
const T1 = '2026-12-05T12:01:00.000Z'

function item(id: string, name: string, extra: Partial<Item> = {}): Item {
  return {
    id,
    name,
    quantity: '',
    section: 'aisles',
    boughtAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...extra,
  }
}

type AddOp = Extract<ListOp, { kind: 'add' }>

const add = (entries: AddOp['entries'], at = T1): AddOp => ({
  kind: 'add',
  at,
  entries,
})

describe('applyOp', () => {
  it('adds new items at the end, one millisecond apart, to Pasillos by default', () => {
    const items = applyOp(
      [item('a', 'Leche')],
      add([
        { id: 'b', name: 'Pan' },
        { id: 'c', name: 'Aguacates', quantity: '2', section: 'produce' },
      ]),
    )
    expect(items.map((i) => [i.id, i.section, i.createdAt])).toEqual([
      ['a', 'aisles', T0],
      ['b', 'aisles', '2026-12-05T12:01:00.000Z'],
      ['c', 'produce', '2026-12-05T12:01:00.001Z'],
    ])
    expect(items[2]?.quantity).toBe('2')
  })

  it('shows a new item in the section the list expects, until the server says', () => {
    const items = applyOp(
      [],
      add([
        { id: 'a', name: 'Leche', guess: 'dairy' },
        { id: 'b', name: 'Tortillas', section: 'aisles', guess: 'dairy' },
      ]),
    )
    expect(items.map((i) => [i.name, i.section])).toEqual([
      ['Leche', 'dairy'],
      ['Tortillas', 'aisles'],
    ])
    // The guess is only for the screen.
    expect(addInput({ id: 'a', name: 'Leche', quantity: '2', guess: 'dairy' })).toEqual({
      id: 'a',
      name: 'Leche',
      quantity: '2',
    })
  })

  it('never repeats a name, like the server', () => {
    const before = [
      item('a', 'Leche', { quantity: '1 galón' }),
      item('b', 'Pan', { boughtAt: T0, quantity: '1' }),
    ]
    const after = applyOp(
      before,
      add([
        { id: 'x', name: 'Leches', quantity: '2' },
        { id: 'y', name: 'pan' },
        { id: 'z', name: 'Café' },
        { id: 'w', name: 'cafés' },
      ]),
    )
    expect(after.map((i) => [i.id, i.quantity, i.boughtAt])).toEqual([
      ['a', '2', null],
      ['b', '1', null],
      ['z', '', null],
    ])
  })

  it('treats a known id as a retry, and restores a removed item where it was', () => {
    const items = [item('a', 'Leche'), item('c', 'Café', { createdAt: T1 })]
    expect(applyOp(items, add([{ id: 'a', name: 'Otra cosa' }]))).toEqual(items)
    const restored = applyOp(
      items,
      add([{ id: 'b', name: 'Pan', boughtAt: T1, createdAt: '2026-12-05T12:00:30.000Z' }]),
    )
    expect(restored.map((i) => i.id)).toEqual(['a', 'b', 'c'])
    expect(restored[1]?.boughtAt).toBe(T1)
  })

  it('updates, marks and unmarks', () => {
    const items = [item('a', 'Leche'), item('b', 'Pan')]
    const bought = applyOp(items, { kind: 'update', at: T1, id: 'a', patch: { bought: true } })
    expect(bought[0]).toMatchObject({ boughtAt: T1, updatedAt: T1 })
    const again = applyOp(bought, {
      kind: 'update',
      at: '2026-12-05T13:00:00.000Z',
      id: 'a',
      patch: { bought: true, quantity: '2' },
    })
    expect(again[0]).toMatchObject({ boughtAt: T1, quantity: '2' })
    const pending = applyOp(again, { kind: 'update', at: T1, id: 'a', patch: { bought: false } })
    expect(pending[0]?.boughtAt).toBeNull()
  })

  it('ignores a rename to a name that is taken, like the server', () => {
    const items = [item('a', 'Leche'), item('b', 'Pan')]
    const op: ListOp = { kind: 'update', at: T1, id: 'b', patch: { name: 'leches', quantity: '3' } }
    expect(applyOp(items, op)).toEqual(items)
    expect(nameTaken(items, 'LECHE')).toBe(true)
    expect(nameTaken(items, 'Leche', 'a')).toBe(false)
  })

  it('removes and clears', () => {
    const items = [item('a', 'Leche'), item('b', 'Pan', { boughtAt: T0 })]
    expect(applyOp(items, { kind: 'remove', id: 'a' }).map((i) => i.id)).toEqual(['b'])
    expect(applyOp(items, { kind: 'remove', id: 'zz' })).toEqual(items)
    expect(applyOp(items, { kind: 'clear', scope: 'bought' }).map((i) => i.id)).toEqual(['a'])
    expect(applyOp(items, { kind: 'clear', scope: 'all' })).toEqual([])
  })
})

describe('applyResponse', () => {
  it('takes the server items and revision', () => {
    const base = { revision: 4, items: [item('a', 'Leche')] }
    const server = item('a', 'Leche', { quantity: '2', updatedAt: T1 })
    const next = applyResponse(base, add([{ id: 'a', name: 'Leche', quantity: '2' }]), {
      revision: 5,
      results: [{ item: server, outcome: 'updated' }],
    })
    expect(next).toEqual({ revision: 5, items: [server] })
    expect(applyResponse(next, { kind: 'remove', id: 'a' }, { revision: 6 })).toEqual({
      revision: 6,
      items: [],
    })
  })
})

describe('describeAdd', () => {
  it('says what happened to each entry', () => {
    const before = [item('a', 'Leche', { quantity: '1' }), item('b', 'Pan', { boughtAt: T0 })]
    const feedback = describeAdd(
      before,
      add([
        { id: 'x', name: 'Leche', quantity: '2' },
        { id: 'y', name: 'Pan' },
        { id: 'z', name: 'Café' },
        { id: 'w', name: 'Café' },
        { id: 'v', name: 'Leche', quantity: '2' },
      ]),
    )
    expect(feedback.map((f) => [f.id, f.name, f.outcome])).toEqual([
      ['a', 'Leche', 'updated'],
      ['b', 'Pan', 'restored'],
      ['z', 'Café', 'added'],
    ])
  })
})

describe('groupList', () => {
  it('shows sections in the order of the store, without the empty ones', () => {
    const view = groupList([
      item('a', 'Café'),
      item('b', 'Leche', { section: 'dairy' }),
      item('c', 'Aguacates', { section: 'produce' }),
      item('d', 'Pan', { boughtAt: T0 }),
      item('e', 'Huevos', { section: 'dairy', boughtAt: T1 }),
    ])
    expect(view.sections.map((s) => [s.section.label, s.items.map((i) => i.name)])).toEqual([
      ['Produce', ['Aguacates']],
      ['Dairy', ['Leche']],
      ['Pasillos', ['Café']],
    ])
    expect(view.bought.map((i) => i.name)).toEqual(['Huevos', 'Pan'])
    expect(view.pendingCount).toBe(3)
  })
})

describe('inStep', () => {
  const base = { revision: 3, items: [item('a', 'Leche'), item('b', 'Pan')] }

  it('expects one revision more for a change, and none for a change that did nothing', () => {
    const removeA: ListOp = { kind: 'remove', id: 'a' }
    expect(inStep(base, removeA, { revision: 4 })).toBe(true)
    expect(inStep(base, { kind: 'remove', id: 'zz' }, { revision: 3 })).toBe(true)
    const addLeche = add([{ id: 'x', name: 'Leche' }])
    expect(
      inStep(base, addLeche, {
        revision: 3,
        results: [{ item: item('a', 'Leche'), outcome: 'unchanged' }],
      }),
    ).toBe(true)
  })

  it('notices when something else changed the list meanwhile', () => {
    // Our change did nothing, yet the revision moved: someone else was there.
    expect(inStep(base, { kind: 'remove', id: 'zz' }, { revision: 4 })).toBe(false)
    const same = { kind: 'update', at: T1, id: 'b', patch: { name: 'Pan' } } as const
    expect(inStep(base, same, { revision: 4, item: item('b', 'Pan') })).toBe(false)
    expect(inStep(base, { kind: 'clear', scope: 'all' }, { revision: 5, removed: 2 })).toBe(false)
  })
})

describe('what the list learns', () => {
  const product = (name: string, extra: Partial<Product> = {}): Product => ({
    name,
    section: 'aisles',
    timesAdded: 1,
    lastAddedAt: T0,
    ...extra,
  })

  it('counts what is added, puts it first and keeps its section', () => {
    const before = [product('Pan', { timesAdded: 4 }), product('Leche', { section: 'dairy' })]
    const after = rememberAdded(
      before,
      [
        { name: 'Leche', section: 'dairy' },
        { name: 'Fresas', section: 'produce' },
      ],
      T1,
    )
    expect(after).toEqual([
      product('Fresas', { section: 'produce', lastAddedAt: T1 }),
      product('Leche', { section: 'dairy', timesAdded: 2, lastAddedAt: T1 }),
      product('Pan', { timesAdded: 4 }),
    ])
    expect(rememberAdded(before, [], T1)).toBe(before)
  })

  it('takes a change of section by hand, under the name it has now', () => {
    const before = [product('Pan'), product('Tortillas', { timesAdded: 3 })]
    expect(rememberCorrection(before, { name: 'tortilla', section: 'dairy' }, T1)).toEqual([
      product('Pan'),
      product('tortilla', { section: 'dairy', timesAdded: 3 }),
    ])
    expect(
      rememberCorrection(before, { name: 'Tortillas de harina', section: 'dairy' }, T1),
    ).toEqual([product('Tortillas de harina', { section: 'dairy', lastAddedAt: T1 }), ...before])
  })
})
