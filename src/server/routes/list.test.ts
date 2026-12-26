import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ApiErrorBody } from '../../shared/api'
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
import { jsonInit, makeTestApp } from '../test-helpers'

const OTHER_EMAIL = 'beto@example.com'

/** The app with one account (and a second one on demand), and JSON helpers bound to a cookie. */
async function setup() {
  const test = await makeTestApp()
  const cookie = await test.register()

  function as(who: string) {
    const call = async <T>(method: string, path: string, body?: unknown, headers = {}) => {
      const res = await test.app.request(
        `/api${path}`,
        jsonInit(method, body, { cookie: who, ...headers }),
      )
      const text = await res.text()
      return {
        status: res.status,
        headers: res.headers,
        body: (text ? JSON.parse(text) : null) as T,
      }
    }
    return {
      list: (headers: Record<string, string> = {}) =>
        call<ListSnapshot>('GET', '/list', undefined, headers),
      add: (items: AddItemInput[]) => call<AddItemsResponse>('POST', '/items', { items }),
      update: (id: string, patch: UpdateItemBody) =>
        call<UpdateItemResponse>('PATCH', `/items/${id}`, patch),
      remove: (id: string) => call<RemoveItemResponse>('DELETE', `/items/${id}`),
      clear: (scope: string) => call<ClearListResponse>('POST', '/list/clear', { scope }),
      call,
    }
  }

  return { ...test, ana: as(cookie), as }
}

const names = (items: Item[]) => items.map((item) => item.name)

describe('the list API', () => {
  it('needs a session', async () => {
    const { app } = await makeTestApp()
    expect((await app.request('/api/list')).status).toBe(401)
    const add = await app.request('/api/items', jsonInit('POST', { items: [{ name: 'Leche' }] }))
    expect(add.status).toBe(401)
  })

  it('starts empty, with revision 0', async () => {
    const { ana } = await setup()
    const res = await ana.list()
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ revision: 0, items: [] })
    expect(res.headers.get('etag')).toBe('"0"')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})

describe('POST /api/items', () => {
  it('adds several in order, as one change, each in its section', async () => {
    const { ana, clock } = await setup()
    const res = await ana.add([
      { name: '  leche  de almendra ', quantity: ' 1   galón ', section: 'dairy' },
      { name: 'café' },
      { name: 'Aguacates', quantity: '2', section: 'produce' },
    ])
    expect(res.status).toBe(200)
    expect(res.body.revision).toBe(1)
    expect(res.body.results.map((r) => r.outcome)).toEqual(['added', 'added', 'added'])
    expect(res.body.results[0]?.item).toMatchObject({
      name: 'Leche de almendra',
      quantity: '1 galón',
      section: 'dairy',
      boughtAt: null,
      createdAt: new Date(clock.now).toISOString(),
    })
    expect(res.body.results[1]?.item).toMatchObject({
      name: 'Café',
      quantity: '',
      section: 'aisles',
    })

    const list = await ana.list()
    expect(list.body.revision).toBe(1)
    expect(names(list.body.items)).toEqual(['Leche de almendra', 'Café', 'Aguacates'])
  })

  it('keeps the id the client made', async () => {
    const { ana } = await setup()
    const id = randomUUID()
    const res = await ana.add([{ id, name: 'Pan' }])
    expect(res.body.results[0]?.item.id).toBe(id)
  })

  it('never repeats a name: a pending one takes the new quantity', async () => {
    const { ana } = await setup()
    const first = await ana.add([{ name: 'Leche', quantity: '1 galón' }])
    const id = first.body.results[0]?.item.id

    const again = await ana.add([{ name: 'LECHES', quantity: '2' }])
    expect(again.body.revision).toBe(2)
    expect(again.body.results[0]).toMatchObject({
      outcome: 'updated',
      item: { id, name: 'Leche', quantity: '2' },
    })

    // Same name, no quantity: nothing changes, not even the revision.
    const same = await ana.add([{ name: 'leche' }])
    expect(same.body.revision).toBe(2)
    expect(same.body.results[0]).toMatchObject({ outcome: 'unchanged', item: { quantity: '2' } })

    // Twice in one request.
    const twice = await ana.add([{ name: 'Pan' }, { name: 'panes' }])
    expect(twice.body.results.map((r) => r.outcome)).toEqual(['added', 'unchanged'])
    expect((await ana.list()).body.items).toHaveLength(2)
  })

  it('brings a bought one back to pending', async () => {
    const { ana } = await setup()
    const added = await ana.add([{ name: 'Plátanos', quantity: '6' }])
    const id = added.body.results[0]?.item.id ?? ''
    await ana.update(id, { bought: true })

    const res = await ana.add([{ name: 'platano' }])
    expect(res.body.results[0]).toMatchObject({
      outcome: 'restored',
      item: { id, name: 'Plátanos', quantity: '6', boughtAt: null },
    })
  })

  it('treats a known id as a retry that changes nothing', async () => {
    const { ana } = await setup()
    const id = randomUUID()
    const first = await ana.add([{ id, name: 'Huevos', quantity: '12' }])
    const retry = await ana.add([{ id, name: 'Huevos', quantity: '12' }])
    expect(retry.body.revision).toBe(first.body.revision)
    expect(retry.body.results[0]).toMatchObject({ outcome: 'unchanged', item: { id } })
  })

  it('brings a removed item back as it was («Deshacer»)', async () => {
    const { ana, clock } = await setup()
    const added = await ana.add([{ name: 'Leche' }, { name: 'Pan' }, { name: 'Café' }])
    clock.now += 60_000
    const pan = added.body.results[1]?.item as Item
    await ana.update(pan.id, { bought: true })
    const bought = (await ana.list()).body.items.find((item) => item.id === pan.id) as Item
    await ana.remove(pan.id)

    clock.now += 60_000
    const res = await ana.add([
      {
        id: bought.id,
        name: bought.name,
        quantity: bought.quantity,
        section: bought.section,
        boughtAt: bought.boughtAt,
        createdAt: bought.createdAt,
      },
    ])
    expect(res.body.results[0]).toMatchObject({
      outcome: 'added',
      item: { ...bought, updatedAt: expect.any(String) },
    })
    expect(names((await ana.list()).body.items)).toEqual(['Leche', 'Pan', 'Café'])
  })

  it('never takes a date from the future', async () => {
    const { ana, clock } = await setup()
    const res = await ana.add([{ name: 'Pan', createdAt: '2030-01-01T00:00:00Z' }])
    expect(res.body.results[0]?.item.createdAt).toBe(new Date(clock.now).toISOString())
  })

  it.each([
    ['more than 50 items', Array.from({ length: 51 }, (_, i) => ({ name: `Cosa ${i}` }))],
    ['no items', []],
    ['a name over 80 characters', [{ name: 'a'.repeat(81) }]],
    ['an empty name', [{ name: '  ' }]],
    ['a quantity over 30 characters', [{ name: 'Pan', quantity: '1'.repeat(31) }]],
    ['NUL in a name', [{ name: 'Pa\u0000n' }]],
    ['an unknown section', [{ name: 'Pan', section: 'bakery' }]],
    ['an id that is not a uuid', [{ id: 'pan-1', name: 'Pan' }]],
  ])('rejects %s with 400', async (_, items) => {
    const { ana } = await setup()
    const res = await ana.call<ApiErrorBody>('POST', '/items', { items })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('bad_request')
    expect(res.body.details?.length).toBeGreaterThan(0)
    expect((await ana.list()).body.revision).toBe(0)
  })

  it('explains limits in Spanish', async () => {
    const { ana } = await setup()
    const res = await ana.call<ApiErrorBody>('POST', '/items', {
      items: [{ name: 'a'.repeat(81) }],
    })
    expect(res.body.error).toBe('El nombre puede tener como mucho 80 caracteres.')
    const notJson = await ana.call<ApiErrorBody>('POST', '/items', 'leche')
    expect(notJson.status).toBe(400)
  })

  it('stops at 500 items per list, adding none of a request that would pass it', async () => {
    const { ana } = await setup()
    for (let batch = 0; batch < 10; batch++) {
      const items = Array.from({ length: 50 }, (_, i) => ({ name: `Cosa ${batch * 50 + i}` }))
      if (batch === 9) items.pop()
      expect((await ana.add(items)).status).toBe(200)
    }
    const full = await ana.call<ApiErrorBody>('POST', '/items', {
      items: [{ name: 'Una más' }, { name: 'Y otra' }],
    })
    expect(full.status).toBe(409)
    expect(full.body.code).toBe('list_full')
    expect((await ana.list()).body.items).toHaveLength(499)

    // A duplicate does not need room.
    expect((await ana.add([{ name: 'Cosa 1', quantity: '2' }])).status).toBe(200)
    expect((await ana.add([{ name: 'La última' }])).status).toBe(200)
  })
})

describe('GET /api/list with If-None-Match', () => {
  it('answers 304 while the list does not change', async () => {
    const { ana } = await setup()
    await ana.add([{ name: 'Leche' }])
    const same = await ana.list({ 'if-none-match': '"1"' })
    expect(same.status).toBe(304)
    expect(same.headers.get('etag')).toBe('"1"')
    expect((await ana.list({ 'if-none-match': 'W/"1"' })).status).toBe(304)

    await ana.add([{ name: 'Pan' }])
    const changed = await ana.list({ 'if-none-match': '"1"' })
    expect(changed.status).toBe(200)
    expect(changed.headers.get('etag')).toBe('"2"')
    expect(changed.body.items).toHaveLength(2)
  })
})

describe('PATCH /api/items/:id', () => {
  it('renames, changes the quantity and the section, and marks as bought or pending', async () => {
    const { ana, clock } = await setup()
    const id = (await ana.add([{ name: 'Lehce' }])).body.results[0]?.item.id ?? ''
    clock.now += 1_000

    const renamed = await ana.update(id, { name: ' leche ', quantity: '1 galón', section: 'dairy' })
    expect(renamed.status).toBe(200)
    expect(renamed.body).toMatchObject({
      revision: 2,
      item: { id, name: 'Leche', quantity: '1 galón', section: 'dairy' },
    })
    expect(renamed.body.item?.updatedAt).toBe(new Date(clock.now).toISOString())

    const bought = await ana.update(id, { bought: true })
    expect(bought.body.item?.boughtAt).toBe(new Date(clock.now).toISOString())
    clock.now += 1_000
    // Marking again keeps the first time.
    const again = await ana.update(id, { bought: true })
    expect(again.body.item?.boughtAt).toBe(bought.body.item?.boughtAt)
    expect(again.body.revision).toBe(bought.body.revision)

    const pending = await ana.update(id, { bought: false, quantity: '' })
    expect(pending.body.item).toMatchObject({ boughtAt: null, quantity: '' })
  })

  it('does not raise the revision when nothing changes', async () => {
    const { ana } = await setup()
    const id = (await ana.add([{ name: 'Pan' }])).body.results[0]?.item.id ?? ''
    const res = await ana.update(id, { name: 'Pan', section: 'aisles' })
    expect(res.body.revision).toBe(1)
    expect((await ana.update(id, {})).body.revision).toBe(1)
  })

  it('refuses a name that another item already has', async () => {
    const { ana } = await setup()
    const added = await ana.add([{ name: 'Leche' }, { name: 'Pan' }])
    const pan = added.body.results[1]?.item.id ?? ''
    const res = await ana.call<ApiErrorBody>('PATCH', `/items/${pan}`, { name: 'leches' })
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'name_taken', error: 'Ya hay «Leches» en la lista.' })
    // Its own name, written differently, is fine.
    expect((await ana.update(pan, { name: 'PANES' })).body.item?.name).toBe('PANES')
  })

  it('answers 404 for what is not there, and 400 for bad changes', async () => {
    const { ana } = await setup()
    expect((await ana.update(randomUUID(), { bought: true })).status).toBe(404)
    expect((await ana.update('no-es-un-id', { bought: true })).status).toBe(404)
    const id = (await ana.add([{ name: 'Pan' }])).body.results[0]?.item.id ?? ''
    expect((await ana.update(id, { name: '' })).status).toBe(400)
    expect((await ana.update(id, { quantity: 'x'.repeat(31) })).status).toBe(400)
    expect((await ana.call('PATCH', `/items/${id}`, { bought: 'sí' })).status).toBe(400)
  })

  it('refuses an `item` that is not valid, whether it is still in the list or not', async () => {
    const { ana } = await setup()
    const id = (await ana.add([{ name: 'Pan' }])).body.results[0]?.item.id ?? ''
    const before = (await ana.list()).body
    const item = { name: 'Pan', quantity: '', section: 'aisles', boughtAt: null }
    for (const bad of [
      null,
      { ...item, name: ' ' },
      { ...item, quantity: 'x'.repeat(31) },
      { ...item, section: 'otra' },
      { ...item, boughtAt: 'ayer' },
      { ...item, boughtAt: undefined },
    ]) {
      for (const target of [id, randomUUID()]) {
        const body = { bought: true, item: bad }
        const res = await ana.call<ApiErrorBody>('PATCH', `/items/${target}`, body)
        expect(res).toMatchObject({ status: 400, body: { code: 'bad_request' } })
      }
    }
    expect((await ana.list()).body).toEqual(before)
  })

  it('does not take `item` for a change of what is still in the list', async () => {
    const { ana } = await setup()
    const id = (await ana.add([{ name: 'Pan' }])).body.results[0]?.item.id ?? ''
    const boughtAt = '2026-12-05T10:00:00.000Z'
    const item = { name: 'Otra cosa', quantity: '9', section: 'dairy', boughtAt } as const
    expect((await ana.update(id, { quantity: '2', item })).body.item).toMatchObject({
      name: 'Pan',
      quantity: '2',
      section: 'aisles',
      boughtAt: null,
    })
  })
})

describe('DELETE /api/items/:id', () => {
  it('removes, and removing again is not an error', async () => {
    const { ana } = await setup()
    const id = (await ana.add([{ name: 'Pan' }, { name: 'Leche' }])).body.results[0]?.item.id ?? ''
    const first = await ana.remove(id)
    expect(first).toMatchObject({ status: 200, body: { revision: 2 } })
    const second = await ana.remove(id)
    expect(second).toMatchObject({ status: 200, body: { revision: 2 } })
    expect((await ana.remove('no-es-un-id')).body.revision).toBe(2)
    expect(names((await ana.list()).body.items)).toEqual(['Leche'])
  })
})

describe('POST /api/list/clear', () => {
  it('removes what is bought, or everything', async () => {
    const { ana } = await setup()
    const added = await ana.add([{ name: 'Leche' }, { name: 'Pan' }, { name: 'Café' }])
    await ana.update(added.body.results[1]?.item.id ?? '', { bought: true })

    const bought = await ana.clear('bought')
    expect(bought.body).toEqual({ revision: 3, removed: 1 })
    expect(names((await ana.list()).body.items)).toEqual(['Leche', 'Café'])
    // Nothing bought left: nothing changes.
    expect((await ana.clear('bought')).body).toEqual({ revision: 3, removed: 0 })

    expect((await ana.clear('all')).body).toEqual({ revision: 4, removed: 2 })
    expect((await ana.list()).body.items).toEqual([])
    expect((await ana.call('POST', '/list/clear', { scope: 'todo' })).status).toBe(400)
  })
})

describe('two accounts', () => {
  it('each sees and changes only its own list', async () => {
    const { ana, as, register } = await setup()
    const beto = as(await register(OTHER_EMAIL))
    const leche = (await ana.add([{ name: 'Leche' }])).body.results[0]?.item as Item

    expect((await beto.list()).body).toEqual({ revision: 0, items: [] })
    expect((await beto.update(leche.id, { bought: true })).status).toBe(404)
    await beto.remove(leche.id)
    await beto.clear('all')
    expect((await ana.list()).body.items).toEqual([leche])

    // The same name is another item in another list; a taken id is not reused.
    const own = await beto.add([{ id: leche.id, name: 'Leche', quantity: '2' }])
    expect(own.body.results[0]?.outcome).toBe('added')
    expect(own.body.results[0]?.item.id).not.toBe(leche.id)
    expect((await ana.list()).body.items).toEqual([leche])
  })
})
