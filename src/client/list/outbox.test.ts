import { describe, expect, it } from 'vitest'
import type { Item } from '../../shared/item'
import { memoryStorage } from '../test/storage'
import { type Queued, readSaved, saveList, saveQueue } from './outbox'

const T0 = '2026-12-05T12:00:00.000Z'

const leche: Item = {
  id: 'a',
  name: 'Leche',
  quantity: '2',
  section: 'dairy',
  boughtAt: null,
  createdAt: T0,
  updatedAt: T0,
}

const queue: Queued[] = [
  { seq: 1, op: { kind: 'add', at: T0, entries: [{ id: 'b', name: 'Pan', guess: 'aisles' }] } },
  // As an older version of the app left it: without how the item was.
  { seq: 2, op: { kind: 'update', at: T0, id: 'a', patch: { bought: true } } },
  { seq: 3, op: { kind: 'remove', id: 'a' } },
  { seq: 4, op: { kind: 'clear', scope: 'bought' } },
  {
    seq: 5,
    op: {
      kind: 'update',
      at: T0,
      id: 'b',
      patch: { bought: true },
      item: { name: 'Pan', quantity: '', section: 'aisles', boughtAt: T0 },
    },
  },
]

const products = [{ name: 'Leche', section: 'dairy' as const, timesAdded: 3, lastAddedAt: T0 }]

describe('the list kept on the device', () => {
  it('keeps the copy of the list and the changes waiting, per account', () => {
    const storage = memoryStorage()
    expect(readSaved(storage, 'ana')).toBeNull()

    saveList(storage, 'ana', { base: { revision: 4, items: [leche] }, products })
    saveQueue(storage, 'ana', queue)
    expect(readSaved(storage, 'ana')).toEqual({
      base: { revision: 4, items: [leche] },
      products,
      queue,
    })
    expect(readSaved(storage, 'luis')).toBeNull()
    expect(Object.keys(storage.contents())).toEqual([
      'compras:v1:ana:list',
      'compras:v1:ana:outbox',
    ])
  })

  it('keeps the changes even without a copy of the list', () => {
    const storage = memoryStorage()
    saveQueue(storage, 'ana', queue)
    expect(readSaved(storage, 'ana')).toEqual({
      base: { revision: 0, items: [] },
      products: [],
      queue,
    })
    saveQueue(storage, 'ana', [])
    expect(readSaved(storage, 'ana')).toBeNull()
  })

  it('leaves aside what does not look right', () => {
    const storage = memoryStorage({
      'compras:v1:ana:list': { base: { revision: -1, items: [] }, products: [] },
      'compras:v1:ana:outbox': [{ seq: 1, op: { kind: 'sell', id: 'a' } }],
      'compras:v1:luis:list': {
        base: { revision: 2, items: [{ ...leche, section: 'bakery' }] },
        products,
      },
    })
    expect(readSaved(storage, 'ana')).toBeNull()
    expect(readSaved(storage, 'luis')).toBeNull()
    storage.setItem('compras:v1:ana:outbox', 'no es JSON')
    expect(readSaved(storage, 'ana')).toBeNull()
  })

  it('drops what it does not know of the changes kept', () => {
    const storage = memoryStorage({
      'compras:v1:ana:outbox': [{ seq: 1, op: { kind: 'remove', id: 'a', extra: 'x' } }],
    })
    expect(readSaved(storage, 'ana')?.queue).toEqual([{ seq: 1, op: { kind: 'remove', id: 'a' } }])
  })
})
