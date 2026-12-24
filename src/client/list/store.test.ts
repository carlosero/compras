import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AddItemInput,
  AddItemsResponse,
  ClearListResponse,
  Item,
  ListSnapshot,
  RemoveItemResponse,
  UpdateItemBody,
  UpdateItemResponse,
} from '../../shared/item'
import { learnedSections, type Product } from '../../shared/products'
import { classify } from '../../shared/sections/classify'
import { ApiError } from '../api'
import type { KeyValueStorage } from '../storage'
import { memoryStorage } from '../test/storage'
import { applyOp, describeAdd, type ListOp, rememberAdded, rememberCorrection } from './ops'
import { createListStore, type ListDeps, RETRY_DELAYS_MS } from './store'

const START = Date.UTC(2026, 11, 5, 12)

/** A server in memory with the same rules, that can fail on demand. */
function fakeServer(items: Item[] = [], now: () => number = () => START) {
  const state = {
    revision: 0,
    items,
    calls: [] as string[],
    /** What the list learned, and how many times the client asked for it. */
    products: [] as Product[],
    productRequests: 0,
    /** Every entry sent to add, as it was sent. */
    sent: [] as AddItemInput[],
    /** Every change to an item that arrived, as it was sent. */
    updates: [] as UpdateItemBody[],
    /** No connection: every request fails until it is back. */
    down: false,
  }
  const failures: ApiError[] = []
  const fail = (status: number, code = 'bad_request', error = 'No.') =>
    failures.push(new ApiError(status, status ? { error, code: code as never } : null, error))

  const noConnection = () => new ApiError(0, null, 'No hay conexión con el servidor.')

  async function change<T>(name: string, op: ListOp, answer: (before: Item[]) => T): Promise<T> {
    state.calls.push(name)
    if (state.down) throw noConnection()
    const failure = failures.shift()
    if (failure) throw failure
    const before = state.items
    state.items = applyOp(before, op)
    if (JSON.stringify(state.items) !== JSON.stringify(before)) state.revision++
    return answer(before)
  }

  const api: ListDeps['api'] = {
    async get(revision?: number): Promise<ListSnapshot | null> {
      state.calls.push(revision === undefined ? 'get' : `get ${revision}`)
      if (state.down) throw noConnection()
      const failure = failures.shift()
      if (failure) throw failure
      return revision === state.revision ? null : { revision: state.revision, items: state.items }
    },
    add: (entries) => {
      state.sent.push(...entries)
      const learned = learnedSections(state.products)
      const at = new Date(now()).toISOString()
      const op: ListOp = {
        kind: 'add',
        at,
        entries: entries.map((e) => ({
          ...e,
          id: e.id ?? 'x',
          section: e.section ?? classify(e.name, learned),
        })),
      }
      return change('add', op, (before): AddItemsResponse => {
        const feedback = describeAdd(before, op as Extract<ListOp, { kind: 'add' }>)
        const taught = feedback.filter(
          (f) =>
            (f.outcome === 'added' || f.outcome === 'restored') &&
            !entries.some((e) => e.id === f.id && e.createdAt),
        )
        state.products = rememberAdded(state.products, taught, at)
        return {
          revision: state.revision,
          results: feedback.map((f) => ({
            outcome: f.outcome,
            item: state.items.find((i) => i.id === f.id) as Item,
          })),
        }
      })
    },
    update: (id, body) => {
      // When it was done on the device; without it, when it arrives.
      const { at = new Date(now()).toISOString(), ...patch } = body
      return change('update', { kind: 'update', at, id, patch }, (before): UpdateItemResponse => {
        state.updates.push(body)
        const item = state.items.find((i) => i.id === id) as Item
        if (item.section !== before.find((i) => i.id === id)?.section) {
          state.products = rememberCorrection(state.products, item, item.updatedAt)
        }
        return { revision: state.revision, item }
      })
    },
    remove: (id) =>
      change(
        'remove',
        { kind: 'remove', id },
        (): RemoveItemResponse => ({ revision: state.revision }),
      ),
    clear: (scope) =>
      change(
        'clear',
        { kind: 'clear', scope },
        (before): ClearListResponse => ({
          revision: state.revision,
          removed: before.length - state.items.length,
        }),
      ),
    async products() {
      state.productRequests++
      return { products: state.products }
    },
  }
  return { state, api, fail }
}

function setup(items: Item[] = [], storage: KeyValueStorage | null = null) {
  /** What time it is, for the device and for the server. */
  const clock = { now: START }
  const server = fakeServer(items, () => clock.now)
  let ids = 0
  const notify = vi.fn()
  const deps: Partial<ListDeps> = {
    api: server.api,
    now: () => clock.now,
    newId: () => `id-${++ids}`,
    notify,
    storage,
  }
  const store = createListStore(deps)
  /** The app closed and opened again on the same device (and the same server). */
  const reopen = () => {
    store.getState().reset()
    return createListStore(deps)
  }
  return { server, store, notify, reopen, clock }
}

/** A change made elsewhere (Claude, another device) while this one was away. */
function elsewhere(server: ReturnType<typeof fakeServer>, op: ListOp) {
  server.state.items = applyOp(server.state.items, op)
  server.state.revision++
}

const rows = (items: Item[]) =>
  items.map((i) => `${i.name}${i.quantity ? ` ${i.quantity}` : ''}${i.boughtAt ? ' ✓' : ''}`)

/** Lets the sync loop run until it has nothing left to do. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  vi.useRealTimers()
})

describe('the list store', () => {
  it('loads the list', async () => {
    const { store } = setup()
    expect(store.getState().status).toBe('idle')
    await store.getState().load()
    expect(store.getState()).toMatchObject({ status: 'ready', base: { revision: 0, items: [] } })
  })

  it('shows changes at once and sends them in order', async () => {
    const { store, server } = setup()
    await store.getState().load()

    const feedback = store.getState().add('leche, 2 aguacates')
    expect(feedback.map((f) => [f.name, f.outcome])).toEqual([
      ['Leche', 'added'],
      ['Aguacates', 'added'],
    ])
    // On screen before the server answers.
    expect(store.getState().items.map((i) => [i.name, i.quantity])).toEqual([
      ['Leche', ''],
      ['Aguacates', '2'],
    ])
    store.getState().toggle('id-1')
    expect(store.getState().items[0]?.boughtAt).not.toBeNull()

    await settle()
    expect(server.state.calls).toEqual(['get', 'add', 'update', 'get 2'])
    expect(server.state.items.map((i) => [i.id, i.boughtAt !== null])).toEqual([
      ['id-1', true],
      ['id-2', false],
    ])
    expect(store.getState()).toMatchObject({ queue: [], base: { revision: 2 } })
  })

  it('says when a name was already there', async () => {
    const { store } = setup()
    await store.getState().load()
    store.getState().add('leche')
    expect(
      store
        .getState()
        .add('Leches, 2 leche')
        .map((f) => f.outcome),
    ).toEqual(['updated'])
    expect(
      store
        .getState()
        .add('leche')
        .map((f) => f.outcome),
    ).toEqual(['unchanged'])
  })

  it('picks up what changed elsewhere after sending', async () => {
    const { store, server } = setup()
    await store.getState().load()
    // Claude adds something meanwhile.
    server.state.items = applyOp(server.state.items, {
      kind: 'add',
      at: new Date(START).toISOString(),
      entries: [{ id: 'claude-1', name: 'Café' }],
    })
    server.state.revision++

    store.getState().add('pan')
    await settle()
    expect(
      store
        .getState()
        .items.map((i) => i.name)
        .sort(),
    ).toEqual(['Café', 'Pan'])
  })

  it('keeps changes and retries while the server cannot be reached', async () => {
    vi.useFakeTimers()
    const { store, server } = setup()
    await store.getState().load()
    server.fail(0)
    server.fail(0)

    store.getState().add('pan')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getState()).toMatchObject({ failures: 1, queue: [{ op: { kind: 'add' } }] })
    expect(store.getState().items.map((i) => i.name)).toEqual(['Pan'])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.getState().failures).toBe(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(store.getState()).toMatchObject({ failures: 0, queue: [] })
    expect(server.state.items.map((i) => i.name)).toEqual(['Pan'])
  })

  it('retries at once when asked', async () => {
    vi.useFakeTimers()
    const { store, server } = setup()
    await store.getState().load()
    server.fail(0)
    store.getState().add('pan')
    await vi.advanceTimersByTimeAsync(0)
    store.getState().retry()
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getState().queue).toEqual([])
    expect(server.state.items).toHaveLength(1)
  })

  it('undoes on screen what the server refuses, and says why', async () => {
    const { store, server, notify } = setup()
    await store.getState().load()
    store.getState().add('leche, pan')
    await settle()

    server.fail(409, 'name_taken', 'Ya hay «Pan» en la lista.')
    store.getState().update('id-1', { quantity: '2' })
    store.getState().toggle('id-2')
    await settle()
    expect(notify).toHaveBeenCalledWith('Ya hay «Pan» en la lista.')
    expect(store.getState().items.map((i) => [i.name, i.quantity, i.boughtAt !== null])).toEqual([
      ['Leche', '', false],
      ['Pan', '', true],
    ])
  })

  it('drops quietly a change to something that is gone', async () => {
    const { store, server, notify } = setup()
    await store.getState().load()
    store.getState().add('leche')
    await settle()
    server.fail(404, 'not_found')
    store.getState().toggle('id-1')
    await settle()
    expect(notify).not.toHaveBeenCalled()
    expect(store.getState().queue).toEqual([])
  })

  it('gives up a change the server keeps failing on', async () => {
    vi.useFakeTimers()
    const { store, server, notify } = setup()
    await store.getState().load()
    server.fail(500)
    server.fail(500)
    server.fail(500)
    store.getState().add('pan')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(notify).toHaveBeenCalledWith('No se pudo guardar un cambio. Vuelve a intentarlo.')
    expect(store.getState().items).toEqual([])
  })

  it('waits for the session and then sends what was pending', async () => {
    const { store, server } = setup()
    await store.getState().load()
    server.fail(401, 'unauthorized')
    store.getState().add('pan')
    await settle()
    expect(store.getState().queue).toHaveLength(1)
    store.getState().add('leche')
    await settle()
    expect(server.state.items).toEqual([])

    store.getState().resume()
    await settle()
    expect(server.state.items.map((i) => i.name)).toEqual(['Pan', 'Leche'])
  })

  it('brings back what was removed or cleared, in its place', async () => {
    const { store, server } = setup()
    await store.getState().load()
    store.getState().add('leche, pan, café')
    await settle()
    store.getState().toggle('id-2')

    const pan = store.getState().remove('id-2') as Item
    expect(store.getState().items.map((i) => i.name)).toEqual(['Leche', 'Café'])
    store.getState().restore([pan])
    expect(store.getState().items.map((i) => i.name)).toEqual(['Leche', 'Pan', 'Café'])

    const removed = store.getState().clear('all')
    expect(removed).toHaveLength(3)
    expect(store.getState().clear('all')).toEqual([])
    store.getState().restore(removed)
    await settle()
    expect(server.state.items.map((i) => [i.name, i.boughtAt !== null])).toEqual([
      ['Leche', false],
      ['Pan', true],
      ['Café', false],
    ])
  })

  it('sends a long list in requests of 50', async () => {
    const { store, server } = setup()
    await store.getState().load()
    const text = Array.from({ length: 120 }, (_, i) => `cosa ${i}`).join(', ')
    expect(store.getState().add(text)).toHaveLength(120)
    await settle()
    expect(server.state.calls.filter((call) => call === 'add')).toHaveLength(3)
    expect(server.state.items.map((i) => i.name).slice(48, 52)).toEqual([
      'Cosa 48',
      'Cosa 49',
      'Cosa 50',
      'Cosa 51',
    ])
  })

  it('shows each new thing in its section at once, with what the list learned', async () => {
    const { store, server } = setup()
    server.state.products = [
      {
        name: 'Tortillas',
        section: 'dairy',
        timesAdded: 3,
        lastAddedAt: '2026-12-01T10:00:00.000Z',
      },
    ]
    await store.getState().load()
    expect(store.getState().products).toEqual(server.state.products)

    const feedback = store.getState().add('tortillas, leche, 2 manzanas, cosa rara')
    expect(feedback.map((f) => [f.name, f.section])).toEqual([
      ['Tortillas', 'dairy'],
      ['Leche', 'dairy'],
      ['Manzanas', 'produce'],
      ['Cosa rara', 'aisles'],
    ])
    expect(store.getState().items.map((i) => i.section)).toEqual([
      'dairy',
      'dairy',
      'produce',
      'aisles',
    ])
    await settle()
    // The server decides: the guess is never sent.
    expect(server.state.sent.map((entry) => Object.keys(entry).sort())).toEqual(
      Array(4).fill(['id', 'name', 'quantity']),
    )
    expect(server.state.items.map((i) => i.section)).toEqual([
      'dairy',
      'dairy',
      'produce',
      'aisles',
    ])
  })

  it('adds a suggestion as it comes, without reading it again', async () => {
    const { store, server } = setup()
    server.state.products = [
      {
        name: 'Tortillas',
        section: 'dairy',
        timesAdded: 3,
        lastAddedAt: '2026-12-01T10:00:00.000Z',
      },
      { name: '2 en 1', section: 'aisles', timesAdded: 1, lastAddedAt: '2026-12-01T10:00:00.000Z' },
    ]
    await store.getState().load()

    const feedback = store.getState().add([
      { name: '  tortillas ', quantity: ' 1   paquete ' },
      // A name that looks like a quantity stays a name.
      { name: '2 en 1', quantity: '' },
      { name: '¡!', quantity: '3' },
    ])
    expect(feedback.map((f) => [f.name, f.section, f.outcome])).toEqual([
      ['Tortillas', 'dairy', 'added'],
      ['2 en 1', 'aisles', 'added'],
    ])
    expect(store.getState().items.map((i) => [i.name, i.quantity])).toEqual([
      ['Tortillas', '1 paquete'],
      ['2 en 1', ''],
    ])
    await settle()
    expect(server.state.items.map((i) => [i.name, i.quantity, i.section])).toEqual([
      ['Tortillas', '1 paquete', 'dairy'],
      ['2 en 1', '', 'aisles'],
    ])
    // The last one added first.
    expect(store.getState().products).toMatchObject([
      { name: '2 en 1', timesAdded: 2 },
      { name: 'Tortillas', timesAdded: 4 },
    ])
  })

  it('learns at once from what is added and from a change of section', async () => {
    const { store, server } = setup()
    await store.getState().load()
    store.getState().add('tortillas')
    expect(store.getState().products).toMatchObject([
      { name: 'Tortillas', section: 'aisles', timesAdded: 1 },
    ])

    store.getState().update('id-1', { section: 'dairy' })
    expect(store.getState().products).toMatchObject([
      { name: 'Tortillas', section: 'dairy', timesAdded: 1 },
    ])
    store.getState().remove('id-1')
    store.getState().add('Tortillas')
    expect(store.getState().items).toMatchObject([{ name: 'Tortillas', section: 'dairy' }])
    await settle()
    expect(server.state.items).toMatchObject([{ name: 'Tortillas', section: 'dairy' }])
    expect(store.getState().products).toMatchObject([
      { name: 'Tortillas', section: 'dairy', timesAdded: 2 },
    ])
  })

  it('asks again what the list learned when it changed elsewhere', async () => {
    const { store, server } = setup()
    await store.getState().load()
    expect(server.state.productRequests).toBe(1)

    // Nothing changed elsewhere: no need to ask.
    store.getState().add('pan')
    await settle()
    expect(server.state.productRequests).toBe(1)

    // Claude adds something meanwhile.
    server.state.items = applyOp(server.state.items, {
      kind: 'add',
      at: new Date(START).toISOString(),
      entries: [{ id: 'claude-1', name: 'Café', section: 'aisles' }],
    })
    server.state.products = rememberAdded(
      server.state.products,
      [{ name: 'Café', section: 'aisles' }],
      new Date(START).toISOString(),
    )
    server.state.revision++
    store.getState().add('leche')
    await settle()
    expect(server.state.productRequests).toBe(2)
    expect(
      store
        .getState()
        .products.map((p) => p.name)
        .sort(),
    ).toEqual(['Café', 'Leche', 'Pan'])
  })

  it('loads the list even if what it learned cannot be loaded', async () => {
    const { store, server } = setup()
    server.api.products = () => Promise.reject(new ApiError(0, null, 'Sin conexión.'))
    await store.getState().load()
    expect(store.getState()).toMatchObject({ status: 'ready', products: [] })
  })

  it('forgets everything on reset, even answers on their way', async () => {
    const { store, server } = setup()
    await store.getState().load()
    store.getState().add('pan')
    store.getState().reset()
    await settle()
    expect(store.getState()).toMatchObject({ status: 'idle', items: [], queue: [] })
    expect(server.state.items).toHaveLength(1)
  })

  it('says when the list cannot be loaded', async () => {
    const { store, server } = setup()
    server.fail(0)
    await store.getState().load()
    expect(store.getState().status).toBe('error')
    store.getState().retry()
    await settle()
    expect(store.getState().status).toBe('ready')
  })
})

describe('the list kept on the device', () => {
  const AT = new Date(START).toISOString()

  it('keeps the list and what waits, and opens with them at once, also without a network', async () => {
    const storage = memoryStorage()
    const { store, server, reopen } = setup([], storage)
    store.getState().open('ana')
    await settle()
    store.getState().add('leche, pan')
    await settle()
    expect(rows(server.state.items)).toEqual(['Leche', 'Pan'])

    // In the store without a network: marked here, it waits.
    server.state.down = true
    store.getState().toggle('id-1')
    await settle()
    expect(store.getState()).toMatchObject({ offline: true, backlog: true })
    expect(storage.contents()['compras:v1:ana:outbox']).toMatchObject([
      { op: { kind: 'update', id: 'id-1', patch: { bought: true } } },
    ])

    // The app closes and opens again, still without a network: all there at once.
    const again = reopen()
    again.getState().open('ana')
    expect(again.getState()).toMatchObject({ status: 'ready', account: 'ana', backlog: true })
    expect(rows(again.getState().items)).toEqual(['Leche ✓', 'Pan'])
    expect(again.getState().products.map((p) => p.name)).toEqual(['Pan', 'Leche'])
    await settle()
    expect(again.getState().offline).toBe(true)
    expect(rows(server.state.items)).toEqual(['Leche', 'Pan'])

    // The connection is back: what waited goes, and the device forgets it.
    server.state.down = false
    again.getState().retry()
    await settle()
    expect(again.getState()).toMatchObject({ offline: false, backlog: false, queue: [] })
    expect(rows(server.state.items)).toEqual(['Leche ✓', 'Pan'])
    expect(storage.contents()['compras:v1:ana:outbox']).toEqual([])
  })

  it('puts what waits on top of a newer copy of the list: on the same item the last change wins', async () => {
    const storage = memoryStorage()
    const { store, server, reopen } = setup([], storage)
    store.getState().open('ana')
    await settle()
    store.getState().add('leche, pan, huevos')
    await settle()

    // Without a network, here: Leche bought, and 2 of Pan.
    server.state.down = true
    store.getState().toggle('id-1')
    store.getState().update('id-2', { quantity: '2' })
    await settle()
    expect(store.getState().queue).toHaveLength(2)

    // Meanwhile, elsewhere (Claude): Café added, Pan to 1 bolsa, Huevos removed.
    elsewhere(server, {
      kind: 'add',
      at: AT,
      entries: [{ id: 'cafe', name: 'Café', section: 'aisles' }],
    })
    elsewhere(server, { kind: 'update', at: AT, id: 'id-2', patch: { quantity: '1 bolsa' } })
    elsewhere(server, { kind: 'remove', id: 'id-3' })

    // Opening again with a connection: first the device's copy, then the
    // newer one with what waited on top, and that is what the server ends with.
    server.state.down = false
    const again = reopen()
    const seen: string[][] = []
    again.subscribe((state) => seen.push(rows(state.items)))
    again.getState().open('ana')
    await settle()
    const shown = seen.filter((list) => list.length > 0)
    expect(shown[0]).toEqual(['Leche ✓', 'Pan 2', 'Huevos'])
    expect(shown.at(-1)).toEqual(['Leche ✓', 'Pan 2', 'Café'])
    expect(shown.filter((list) => list.includes('Pan 1 bolsa'))).toEqual([])
    expect(rows(server.state.items)).toEqual(['Leche ✓', 'Pan 2', 'Café'])
    expect(again.getState()).toMatchObject({ queue: [], backlog: false })
  })

  it('tries again with a growing wait up to a minute, and at once on a new change', async () => {
    vi.useFakeTimers()
    const { store, server } = setup()
    store.getState().open(null)
    await vi.advanceTimersByTimeAsync(0)
    server.state.down = true
    store.getState().add('pan')
    await vi.advanceTimersByTimeAsync(0)
    const attempts = () => server.state.calls.filter((call) => call === 'add').length
    expect(attempts()).toBe(1)

    for (const wait of [...RETRY_DELAYS_MS, 60_000, 60_000]) {
      const before = attempts()
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(attempts()).toBe(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(attempts()).toBe(before + 1)
    }
    expect(RETRY_DELAYS_MS.at(-1)).toBe(60_000)

    // Someone is using the list: a new change does not wait for the next try.
    server.state.down = false
    store.getState().add('leche')
    await vi.advanceTimersByTimeAsync(0)
    expect(rows(server.state.items)).toEqual(['Pan', 'Leche'])
    expect(store.getState()).toMatchObject({ queue: [], failures: 0, offline: false })
  })

  it('takes a server down for a moment as no connection, and does not give up', async () => {
    vi.useFakeTimers()
    const { store, server, notify } = setup()
    await store.getState().load()
    server.fail(429)
    store.getState().add('pan')
    await vi.advanceTimersByTimeAsync(0)
    // Busy is not offline, but the change waits all the same.
    expect(store.getState()).toMatchObject({ offline: false, backlog: true })

    for (const status of [502, 503, 504, 522, 503, 502]) server.fail(status)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(store.getState().offline).toBe(true)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(notify).not.toHaveBeenCalled()
    expect(rows(server.state.items)).toEqual(['Pan'])
    expect(store.getState()).toMatchObject({ offline: false, backlog: false, queue: [] })
  })

  it('keeps «Sin conexión» while the browser says so, even if an answer already on its way arrives', async () => {
    const server = fakeServer()
    let browserOnline = true
    const store = createListStore({
      api: server.api,
      now: () => START,
      newId: () => 'id-1',
      notify: vi.fn(),
      storage: null,
      online: () => browserOnline,
    })
    await store.getState().load()

    // The change goes out, and the connection is gone before its answer is read.
    store.getState().add('pan')
    browserOnline = false
    store.getState().connectionLost()
    await settle()
    expect(rows(server.state.items)).toEqual(['Pan'])
    expect(store.getState()).toMatchObject({ offline: true, queue: [] })

    // A catch-up that gets through does not hide it either.
    store.getState().retry()
    await settle()
    expect(store.getState().offline).toBe(true)

    // Only the browser saying it is back does.
    browserOnline = true
    store.getState().connectionBack()
    await settle()
    expect(store.getState().offline).toBe(false)
  })

  it('stops on a 401 and keeps what waits, also on the device', async () => {
    const storage = memoryStorage()
    const { store, server, reopen } = setup([], storage)
    store.getState().open('ana')
    await settle()
    server.fail(401, 'unauthorized')
    store.getState().add('pan')
    await settle()
    store.getState().add('leche')
    await settle()
    expect(server.state.items).toEqual([])

    // Even if the app closes before logging in again.
    const again = reopen()
    server.fail(401, 'unauthorized')
    again.getState().open('ana')
    await settle()
    expect(rows(again.getState().items)).toEqual(['Pan', 'Leche'])
    expect(server.state.calls.filter((call) => call === 'add')).toHaveLength(1)

    again.getState().resume()
    await settle()
    expect(rows(server.state.items)).toEqual(['Pan', 'Leche'])
    expect(storage.contents()['compras:v1:ana:outbox']).toEqual([])
  })

  it('drops a change the server refuses, also from the device, and says why', async () => {
    const storage = memoryStorage()
    const { store, server, notify } = setup([], storage)
    store.getState().open('ana')
    await settle()
    store.getState().add('leche')
    await settle()
    server.fail(409, 'list_full', 'La lista ya tiene 500 artículos.')
    store.getState().add('pan')
    await settle()
    expect(notify).toHaveBeenCalledWith('La lista ya tiene 500 artículos.')
    expect(rows(store.getState().items)).toEqual(['Leche'])
    expect(storage.contents()['compras:v1:ana:outbox']).toEqual([])
  })

  it('does not send while the list loads, so an older copy cannot undo a change', async () => {
    const storage = memoryStorage()
    const { store, server, reopen } = setup([], storage)
    store.getState().open('ana')
    await settle()
    store.getState().add('pan')
    await settle()

    const get = server.api.get
    let release = () => {}
    server.api.get = async (revision) => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return get(revision)
    }
    const again = reopen()
    again.getState().open('ana')
    again.getState().toggle('id-1')
    await settle()
    expect(server.state.calls).not.toContain('update')

    server.api.get = get
    release()
    await settle()
    expect(rows(server.state.items)).toEqual(['Pan ✓'])
    expect(rows(again.getState().items)).toEqual(['Pan ✓'])
  })

  it('opens each account with its own copy, and leaving one does not erase it', async () => {
    const storage = memoryStorage()
    const { store } = setup([], storage)
    store.getState().open('ana')
    await settle()
    store.getState().add('pan')
    await settle()

    store.getState().open('luis')
    expect(store.getState()).toMatchObject({ account: 'luis', status: 'loading', items: [] })
    await settle()
    store.getState().reset()
    expect(Object.keys(storage.contents())).toContain('compras:v1:ana:list')

    store.getState().open('ana')
    expect(store.getState()).toMatchObject({ account: 'ana', status: 'ready' })
    expect(rows(store.getState().items)).toEqual(['Pan'])
  })
})

describe('when each change was made', () => {
  const HOUR = 60 * 60_000
  const iso = (offsetMs = 0) => new Date(START + offsetMs).toISOString()

  const pan: Item = {
    id: 'pan',
    name: 'Pan',
    quantity: '',
    section: 'aisles',
    boughtAt: null,
    createdAt: iso(-HOUR),
    updatedAt: iso(-HOUR),
  }

  it('sends when it was marked, not when it could be sent', async () => {
    const { store, server, clock } = setup([pan])
    await store.getState().load()
    server.state.down = true
    store.getState().toggle('pan')
    await settle()
    expect(server.state.updates).toEqual([])

    clock.now = START + 5 * HOUR
    server.state.down = false
    store.getState().retry()
    await settle()
    expect(server.state.updates).toEqual([{ bought: true, at: iso() }])
    expect(server.state.items).toMatchObject([{ boughtAt: iso(), updatedAt: iso() }])
    // The answer of the server, on screen: the same time.
    expect(store.getState()).toMatchObject({
      queue: [],
      base: { items: [{ boughtAt: iso() }] },
      items: [{ boughtAt: iso() }],
    })
  })

  it('sends marking and unmarking without a network as two changes, each with its time', async () => {
    const { store, server, clock } = setup([pan])
    await store.getState().load()
    server.state.down = true
    store.getState().toggle('pan')
    clock.now = START + HOUR
    store.getState().toggle('pan')
    await settle()

    clock.now = START + 5 * HOUR
    server.state.down = false
    store.getState().retry()
    await settle()
    expect(server.state.updates).toEqual([
      { bought: true, at: iso() },
      { bought: false, at: iso(HOUR) },
    ])
    expect(rows(server.state.items)).toEqual(['Pan'])
    expect(rows(store.getState().items)).toEqual(['Pan'])
  })

  it('keeps each time when the app closes before sending', async () => {
    const { store, server, reopen, clock } = setup([pan], memoryStorage())
    store.getState().open('ana')
    await settle()
    server.state.down = true
    store.getState().toggle('pan')
    clock.now = START + HOUR
    store.getState().toggle('pan')
    clock.now = START + 2 * HOUR
    store.getState().toggle('pan')
    await settle()

    clock.now = START + 8 * HOUR
    server.state.down = false
    const again = reopen()
    again.getState().open('ana')
    await settle()
    expect(server.state.updates).toEqual([
      { bought: true, at: iso() },
      { bought: false, at: iso(HOUR) },
      { bought: true, at: iso(2 * HOUR) },
    ])
    expect(server.state.items).toMatchObject([{ boughtAt: iso(2 * HOUR) }])
    expect(again.getState()).toMatchObject({ queue: [], items: [{ boughtAt: iso(2 * HOUR) }] })
  })

  it('sends the time of what an older version of the app left waiting', async () => {
    // As that version wrote it: this must keep being read.
    const storage = memoryStorage({
      'compras:v1:ana:list': { base: { revision: 0, items: [pan] }, products: [] },
      'compras:v1:ana:outbox': [
        { seq: 7, op: { kind: 'update', at: iso(), id: 'pan', patch: { bought: true } } },
      ],
    })
    const { store, server, clock } = setup([pan], storage)
    clock.now = START + 5 * HOUR
    store.getState().open('ana')
    await settle()
    expect(server.state.updates).toEqual([{ bought: true, at: iso() }])
    expect(store.getState()).toMatchObject({ queue: [], items: [{ boughtAt: iso() }] })
    expect(storage.contents()['compras:v1:ana:outbox']).toEqual([])
  })

  it('sends when something was edited too', async () => {
    const { store, server, clock } = setup([pan])
    await store.getState().load()
    server.state.down = true
    store.getState().update('pan', { name: 'Pan de caja', quantity: '2', section: 'dairy' })
    await settle()

    clock.now = START + 5 * HOUR
    server.state.down = false
    store.getState().retry()
    await settle()
    expect(server.state.updates).toEqual([
      { name: 'Pan de caja', quantity: '2', section: 'dairy', at: iso() },
    ])
    expect(store.getState().items).toMatchObject([{ name: 'Pan de caja', updatedAt: iso() }])
  })
})
