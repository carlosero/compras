import { describe, expect, it } from 'vitest'
import type { Item } from '../../shared/item'
import type { Product } from '../../shared/products'
import {
  type Aliases,
  addInput,
  answeredIds,
  applyOp,
  applyOps,
  applyResponse,
  applyShown,
  describeAdd,
  groupList,
  inStep,
  type ListOp,
  NO_ALIASES,
  nameTaken,
  reapply,
  rememberAdded,
  rememberCorrection,
  type Shown,
  updateOp,
  waitingId,
  withIds,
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

const update = (id: string, patch: Extract<ListOp, { kind: 'update' }>['patch']): ListOp => ({
  kind: 'update',
  at: T1,
  id,
  patch,
})
const remove = (id: string): ListOp => ({ kind: 'remove', id })
const ids = (aliases: Aliases) => Object.fromEntries(aliases)

describe('something added here that the list already had', () => {
  // The phone added «Leche» as `phone`; Claude had added it as `claude`.
  const claude = item('claude', 'Leche', { quantity: '1 galón' })
  const added = add([{ id: 'phone', name: 'Leche', quantity: '' }])

  it('takes what was done to it to the item the list had', () => {
    const itemsAfter = (...ops: ListOp[]) => applyOps([claude], [added, ...ops]).items
    expect(itemsAfter()).toEqual([claude])
    expect(itemsAfter(update('phone', { bought: true }))).toEqual([
      { ...claude, boughtAt: T1, updatedAt: T1 },
    ])
    expect(itemsAfter(update('phone', { name: 'Leche entera', quantity: '2' }))).toMatchObject([
      { id: 'claude', name: 'Leche entera', quantity: '2' },
    ])
    expect(itemsAfter(remove('phone'))).toEqual([])
    // «Deshacer»: the same item again, as the server will do.
    const back = add([{ id: 'phone', name: 'Leche', boughtAt: T1, createdAt: T1 }])
    expect(itemsAfter(update('phone', { bought: true }), remove('phone'), back)).toMatchObject([
      { id: 'claude', name: 'Leche', boughtAt: T1 },
    ])
  })

  it('knows each one in the same request, and a name said twice', () => {
    const { items, aliases } = applyOps(
      [claude],
      [
        add([
          { id: 'pan', name: 'Pan' },
          { id: 'phone', name: 'Leche' },
          { id: 'cafe', name: 'Café' },
          { id: 'cafe-2', name: 'cafés' },
        ]),
        update('cafe-2', { bought: true }),
      ],
    )
    expect(items.map((i) => [i.id, i.boughtAt])).toEqual([
      ['claude', null],
      ['pan', null],
      ['cafe', T1],
    ])
    expect(ids(aliases)).toEqual({ phone: 'claude', 'cafe-2': 'cafe' })
  })

  it('follows the item that takes its place after removing it', () => {
    const { items, aliases } = applyOps(
      [],
      [
        added,
        add([{ id: 'again', name: 'Leche' }]),
        remove('phone'),
        add([{ id: 'other', name: 'Leche' }]),
        // «Deshacer» of the first one: its name is there again.
        added,
        update('again', { bought: true }),
      ],
    )
    expect(items).toMatchObject([{ id: 'other', boughtAt: T1 }])
    expect(ids(aliases)).toEqual({ phone: 'other', again: 'other' })
  })

  it('goes with the ids of the answer, each entry with its result', () => {
    const op = add([
      { id: 'a', name: 'Pan' },
      { id: 'phone', name: 'Leche' },
      { id: 'b', name: 'Leches' },
    ])
    const pan = item('a', 'Pan')
    const renamed = answeredIds(op, {
      revision: 3,
      results: [
        { item: pan, outcome: 'added' },
        { item: claude, outcome: 'unchanged' },
        { item: claude, outcome: 'unchanged' },
      ],
    })
    expect(ids(renamed)).toEqual({ phone: 'claude', b: 'claude' })
    expect(answeredIds(remove('phone'), { revision: 3, changed: true })).toBe(NO_ALIASES)

    const waiting = [
      update('phone', { bought: true }),
      update('a', { bought: true }),
      remove('b'),
      add([
        { id: 'phone', name: 'Leche', boughtAt: T1, createdAt: T0 },
        { id: 'c', name: 'Café', guess: 'aisles' },
      ]),
      { kind: 'clear', scope: 'bought' } as const,
    ]
    expect(waiting.map((change) => withIds(change, renamed))).toEqual([
      update('claude', { bought: true }),
      update('a', { bought: true }),
      remove('claude'),
      add([
        { id: 'claude', name: 'Leche', boughtAt: T1, createdAt: T0 },
        { id: 'c', name: 'Café', guess: 'aisles' },
      ]),
      { kind: 'clear', scope: 'bought' },
    ])
  })
})

describe('what is on screen when its id changes', () => {
  const claude = item('claude', 'Leche')
  const added = add([{ id: 'phone', name: 'Leche' }])
  const nothing: Shown = { items: [], aliases: NO_ALIASES, moved: NO_ALIASES }
  const before = { ...applyShown(nothing, added), ops: [added] }

  it('remembers the id it had, with a newer copy or with the answer', () => {
    expect(before.items.map((i) => i.id)).toEqual(['phone'])
    const copy = reapply(before, [claude], [added])
    expect(copy.items).toEqual([claude])
    expect(ids(copy.moved)).toEqual({ phone: 'claude' })

    const answer = reapply(before, [claude], [], new Map([['phone', 'claude']]))
    expect(answer.items).toEqual([claude])
    expect(ids(answer.moved)).toEqual({ phone: 'claude' })
    // Nothing waits: only the screen has something to remember.
    expect(answer.aliases.size).toBe(0)
  })

  it('goes back to its own when the other one is gone, or to the one that replaced it', () => {
    const copy = { ...reapply(before, [claude], [added]), ops: [added] }
    const own = reapply(copy, [], [added])
    expect(own.items.map((i) => i.id)).toEqual(['phone'])
    expect(ids(own.moved)).toEqual({ claude: 'phone' })

    const replaced = reapply(copy, [item('other', 'Leche')], [added])
    expect(ids(replaced.moved)).toEqual({ phone: 'other', claude: 'other' })
  })

  it('does not take for another what is still on screen by its own id', () => {
    const copy = { ...reapply(before, [claude], [added]), ops: [added] }
    // Renamed elsewhere: now they are two.
    const renamed = { ...claude, name: 'Crema' }
    const two = reapply(copy, [renamed], [added])
    expect(two.items.map((i) => [i.id, i.name])).toEqual([
      ['claude', 'Crema'],
      ['phone', 'Leche'],
    ])
    expect(two.moved.size).toBe(0)
    // Nor what comes back by the id it had.
    const own = reapply(copy, [], [added])
    expect(applyShown(own, add([{ id: 'claude', name: 'Crema' }])).moved.size).toBe(0)
  })

  it('makes its changes wait with the id it was added with, while that waits', () => {
    const copy = { ...reapply(before, [claude, item('b', 'Pan')], [added]), ops: [added] }
    expect(waitingId(copy, 'claude')).toBe('phone')
    expect(waitingId(copy, 'phone')).toBe('phone')
    expect(waitingId(copy, 'b')).toBe('b')
    // Added twice: with the last one, the last to be answered.
    const again = add([{ id: 'again', name: 'leches' }])
    const twice = { ...applyShown(copy, again), ops: [added, again] }
    expect(waitingId(twice, 'claude')).toBe('again')
    // Answered: with the one it has.
    const answer = { ...reapply(copy, [claude], [], new Map([['phone', 'claude']])), ops: [] }
    expect(waitingId(answer, 'phone')).toBe('claude')
  })
})

describe('updateOp', () => {
  it('says how the change leaves the item', () => {
    const milk = item('a', 'Leche', { quantity: '2', section: 'dairy' })
    expect(updateOp(milk, { bought: true }, T1)).toEqual({
      kind: 'update',
      at: T1,
      id: 'a',
      patch: { bought: true },
      item: { name: 'Leche', quantity: '2', section: 'dairy', boughtAt: T1 },
    })
    const bought = { ...milk, boughtAt: T0 }
    // Back to pending: when it had been bought, the purchase to take back.
    expect(updateOp(bought, { bought: false }, T1).item?.boughtAt).toBe(T0)
    expect(updateOp(bought, { name: 'Leche entera', quantity: '' }, T1, 'b')).toMatchObject({
      id: 'b',
      item: { name: 'Leche entera', quantity: '', boughtAt: T0 },
    })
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
    expect(
      applyResponse(next, { kind: 'remove', id: 'a' }, { revision: 6, changed: true }),
    ).toEqual({
      revision: 6,
      items: [],
    })
  })

  it('takes away what someone else had removed', () => {
    const base = { revision: 4, items: [item('a', 'Leche'), item('b', 'Pan')] }
    const op = update('a', { bought: true })
    expect(applyResponse(base, op, { revision: 5, item: null, changed: false }).items).toEqual([
      item('b', 'Pan'),
    ])
  })

  it('never has a name twice: the other item with it is gone', () => {
    const base = { revision: 4, items: [item('a', 'Leche'), item('b', 'Pan')] }
    const own = item('phone', 'Leches')
    const op = add([{ id: 'phone', name: 'Leches' }])
    const next = applyResponse(base, op, {
      revision: 6,
      results: [{ item: own, outcome: 'added' }],
    })
    expect(next.items).toEqual([item('b', 'Pan'), own])
  })

  it('keeps the revision while the copy lacks what changed elsewhere', () => {
    const base = { revision: 4, items: [item('a', 'Leche')] }
    // Two changes: this one, and one this device does not know.
    expect(
      applyResponse(base, { kind: 'remove', id: 'a' }, { revision: 6, changed: true }),
    ).toEqual({
      revision: 4,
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
    expect(inStep(base, removeA, { revision: 4, changed: true })).toBe(true)
    expect(inStep(base, { kind: 'remove', id: 'zz' }, { revision: 3, changed: false })).toBe(true)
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
    expect(inStep(base, { kind: 'remove', id: 'zz' }, { revision: 4, changed: false })).toBe(false)
    const same = { kind: 'update', at: T1, id: 'b', patch: { name: 'Pan' } } as const
    expect(inStep(base, same, { revision: 4, item: item('b', 'Pan'), changed: false })).toBe(false)
    expect(inStep(base, { kind: 'clear', scope: 'all' }, { revision: 5, removed: 2 })).toBe(false)
    // It was gone: someone removed it, and this change did nothing to the list.
    expect(inStep(base, same, { revision: 4, item: null, changed: false })).toBe(false)
    expect(inStep(base, { ...same, id: 'zz' }, { revision: 3, item: null, changed: false })).toBe(
      true,
    )
    // Someone did the same here and more elsewhere, all in one change: the
    // copy lacks the rest, though the revision is the next one.
    const mark = update('a', { bought: true })
    const marked = item('a', 'Leche', { boughtAt: T1 })
    expect(inStep(base, mark, { revision: 4, item: marked, changed: false })).toBe(false)
    expect(inStep(base, { kind: 'remove', id: 'a' }, { revision: 4, changed: false })).toBe(false)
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
