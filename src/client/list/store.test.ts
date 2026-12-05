import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AddItemsResponse,
  ClearListResponse,
  Item,
  ListSnapshot,
  RemoveItemResponse,
  UpdateItemResponse,
} from '../../shared/item'
import { ApiError } from '../api'
import { applyOp, describeAdd, type ListOp } from './ops'
import { createListStore, type ListDeps } from './store'

const START = Date.UTC(2026, 11, 5, 12)

/** A server in memory with the same rules, that can fail on demand. */
function fakeServer(items: Item[] = []) {
  const state = { revision: 0, items, calls: [] as string[] }
  const failures: ApiError[] = []
  const fail = (status: number, code = 'bad_request', error = 'No.') =>
    failures.push(new ApiError(status, status ? { error, code: code as never } : null, error))

  async function change<T>(name: string, op: ListOp, answer: (before: Item[]) => T): Promise<T> {
    state.calls.push(name)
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
      const failure = failures.shift()
      if (failure) throw failure
      return revision === state.revision ? null : { revision: state.revision, items: state.items }
    },
    add: (entries) => {
      const op: ListOp = {
        kind: 'add',
        at: new Date(START).toISOString(),
        entries: entries.map((e) => ({ ...e, id: e.id ?? 'x' })),
      }
      return change('add', op, (before): AddItemsResponse => {
        const feedback = describeAdd(before, op as Extract<ListOp, { kind: 'add' }>)
        return {
          revision: state.revision,
          results: feedback.map((f) => ({
            outcome: f.outcome,
            item: state.items.find((i) => i.id === f.id) as Item,
          })),
        }
      })
    },
    update: (id, patch) =>
      change(
        'update',
        { kind: 'update', at: new Date(START).toISOString(), id, patch: patch as never },
        (): UpdateItemResponse => ({
          revision: state.revision,
          item: state.items.find((i) => i.id === id) as Item,
        }),
      ),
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
  }
  return { state, api, fail }
}

function setup(items: Item[] = []) {
  const server = fakeServer(items)
  let ids = 0
  const notify = vi.fn()
  const store = createListStore({
    api: server.api,
    now: () => START,
    newId: () => `id-${++ids}`,
    notify,
  })
  return { server, store, notify }
}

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
