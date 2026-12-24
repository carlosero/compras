// The real queue of the client (list/store.ts with api.ts) against the real
// server and its database, with nothing pretended in between: only the
// signal, the clocks and where the phone keeps things belong to the test.

import { AsyncLocalStorage } from 'node:async_hooks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listApi } from '../client/api'
import { createListStore } from '../client/list/store'
import { memoryStorage } from '../client/test/storage'
import type { ListSnapshot } from '../shared/item'
import { jsonInit, makeTestApp, type TestApp } from './test-helpers'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const iso = (time: number) => new Date(time).toISOString()

/** What the browser says the time zone of the device is. */
function deviceIn(timeZone: string) {
  const options = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }).resolvedOptions()
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...options,
    timeZone,
  })
}

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/** The signal of the phone a request leaves from: `fetch` is one for all of them. */
const sender = new AsyncLocalStorage<Fetch>()

/** Every phone of the test, to turn them off at the end. */
const phones: Array<{ turnOff(): Promise<void> }> = []

beforeEach(() => {
  deviceIn('UTC')
  const fetchFromPhone: Fetch = (input, init) => {
    const send = sender.getStore()
    if (!send) throw new Error('A request from no phone')
    return send(input, init)
  }
  vi.stubGlobal('fetch', fetchFromPhone)
})

afterEach(async () => {
  // Before the database closes: no retry is left waiting.
  for (const phone of phones.splice(0)) await phone.turnOff()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A phone with the app open, the session of `cookie`, and its own signal, clock and storage. */
async function makePhone(app: TestApp['app'], cookie: string, now: number) {
  const clock = { now }
  const storage = memoryStorage()
  /** `last request`: the next one reaches the server, but its answer is lost with the signal. */
  let signal: 'on' | 'last request' | 'off' = 'on'
  /** Requests the store has not finished with. */
  let pending = 0

  const send: Fetch = async (input, init) => {
    if (signal === 'off') throw new TypeError('Failed to fetch')
    const cut = signal === 'last request'
    if (cut) signal = 'off'
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    const res = await app.request(String(input), { ...init, headers })
    if (cut) throw new TypeError('Failed to fetch')
    return res
  }

  /** The real API client; it only notes which phone it is and what is on its way. */
  const api = new Proxy(listApi, {
    get(target, name, receiver) {
      const method: (...args: unknown[]) => Promise<unknown> = Reflect.get(target, name, receiver)
      return async (...args: unknown[]) => {
        pending++
        try {
          return await sender.run(send, () => method(...args))
        } finally {
          pending--
        }
      }
    },
  })

  /** Until the store has nothing on its way (what waits for a retry keeps waiting). */
  async function idle() {
    do {
      await new Promise((resolve) => setImmediate(resolve))
    } while (pending > 0)
  }

  const start = () => {
    const store = createListStore({
      api,
      now: () => clock.now,
      storage,
      online: () => signal !== 'off',
      // Nothing here is a change the server refuses: that would only be said on screen.
      notify: (text) => {
        throw new Error(`Unexpected notice: ${text}`)
      },
    })
    store.getState().open('ana')
    return store
  }
  let store = start()

  const list = () => store.getState()

  /** Everything sent, and the list as the server has it now. */
  async function synced() {
    await idle()
    expect(list().queue).toEqual([])
    list().retry()
    await idle()
    expect(list()).toMatchObject({ status: 'ready', offline: false, queue: [] })
  }

  const phone = {
    clock,
    list,
    idle,
    item(name: string) {
      const item = list().items.find((candidate) => candidate.name === name)
      if (!item) throw new Error(`${name} is not on the phone`)
      return item
    },
    synced,
    async loseSignal() {
      await idle()
      signal = 'off'
      list().connectionLost()
    },
    async recoverSignal() {
      await idle()
      signal = 'on'
      list().connectionBack()
      await synced()
    },
    /** The signal is back only for one request to get there, not for its answer. */
    async recoverSignalForOneRequest() {
      await idle()
      signal = 'last request'
      list().connectionBack()
      await idle()
      expect(signal).toBe('off')
    },
    /** The app closed, and opened again with only what the phone kept. */
    async reopen() {
      await idle()
      list().reset()
      store = start()
      await idle()
    },
    async turnOff() {
      signal = 'off'
      list().reset()
      await idle()
    },
  }
  phones.push(phone)
  await synced()
  return phone
}

interface PurchaseRow {
  name: string
  quantity: string
  bought_at: Date | string
  bought_on: string
}

/** The app with one account and its phone, both with the same time until a test says otherwise. */
async function setup(start?: number) {
  const { app, sql, clock, register, login } = await makeTestApp({ start })
  const cookie = await register()
  const phone = await makePhone(app, cookie, clock.now)
  const clocks = [clock, phone.clock]

  return {
    clock,
    phone,
    /** Another phone of the same account. */
    async secondPhone() {
      const second = await makePhone(app, await login(), clock.now)
      clocks.push(second.clock)
      return second
    },
    /** Time goes by for everyone; each clock keeps what it was ahead. */
    pass(ms: number) {
      for (const each of clocks) each.now += ms
    },
    /** A change made elsewhere (Claude), straight to the server. */
    async addElsewhere(name: string) {
      const res = await app.request(
        '/api/items',
        jsonInit('POST', { items: [{ name }] }, { cookie }),
      )
      expect(res.status).toBe(200)
    },
    async serverItems() {
      const res = await app.request('/api/list', { headers: { cookie } })
      return ((await res.json()) as ListSnapshot).items
    },
    /** The history as it is in the database, the first one kept first. */
    async purchases() {
      const rows = await sql.query<PurchaseRow>(
        `SELECT name, quantity, bought_at, to_char(bought_on, 'YYYY-MM-DD') AS bought_on
         FROM purchases ORDER BY id`,
      )
      return rows.map((row) => ({
        name: row.name,
        quantity: row.quantity,
        boughtAt: iso(new Date(row.bought_at).getTime()),
        boughtOn: row.bought_on,
      }))
    },
  }
}

describe('bought without signal and sent hours later', () => {
  it.each([
    ['the app stays open', false],
    ['the app is closed and opened again', true],
  ])('keeps the moment of the tap when %s', async (_, closed) => {
    const { phone, clock, pass, purchases, serverItems } = await setup()
    phone.list().add('Leche')
    await phone.synced()

    await phone.loseSignal()
    pass(HOUR)
    const tap = phone.clock.now
    phone.list().toggle(phone.item('Leche').id)
    await phone.idle()
    pass(2 * HOUR)
    if (closed) await phone.reopen()
    pass(3 * HOUR)
    expect(phone.item('Leche').boughtAt).toBe(iso(tap))
    expect(await purchases()).toEqual([])

    await phone.recoverSignal()
    expect(clock.now - tap).toBe(5 * HOUR)
    expect(await purchases()).toEqual([
      { name: 'Leche', quantity: '', boughtAt: iso(tap), boughtOn: '2026-12-05' },
    ])
    expect(await serverItems()).toMatchObject([{ name: 'Leche', boughtAt: iso(tap) }])
  })

  it('leaves no purchase when it was unmarked too', async () => {
    const { phone, pass, purchases, serverItems } = await setup()
    phone.list().add('Leche')
    await phone.synced()

    await phone.loseSignal()
    const { id } = phone.item('Leche')
    phone.list().toggle(id)
    pass(5 * MINUTE)
    phone.list().toggle(id)
    expect(phone.list().queue).toHaveLength(2)
    pass(13 * HOUR)

    await phone.recoverSignal()
    expect(await purchases()).toEqual([])
    expect(await serverItems()).toMatchObject([{ name: 'Leche', boughtAt: null }])
    expect(phone.item('Leche').boughtAt).toBeNull()
  })

  it('is one purchase after «Quitar comprados» and «Deshacer»', async () => {
    const { phone, pass, purchases, serverItems } = await setup()
    phone.list().add('2 Leche')
    await phone.synced()

    await phone.loseSignal()
    const tap = phone.clock.now
    phone.list().toggle(phone.item('Leche').id)
    pass(MINUTE)
    const removed = phone.list().clear('bought')
    expect(phone.list().items).toEqual([])
    phone.list().restore(removed)
    expect(phone.list().queue.map(({ op }) => op.kind)).toEqual(['update', 'clear', 'add'])
    pass(13 * HOUR)

    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ name: 'Leche', quantity: '2', boughtAt: iso(tap) }])
    expect(await serverItems()).toMatchObject([{ name: 'Leche', boughtAt: iso(tap) }])
  })

  it('has what was edited an hour after marking it', async () => {
    const { phone, pass, purchases } = await setup()
    phone.list().add('Leche')
    await phone.synced()

    await phone.loseSignal()
    const tap = phone.clock.now
    const { id } = phone.item('Leche')
    phone.list().toggle(id)
    pass(HOUR)
    expect(phone.list().update(id, { name: 'Leche entera', quantity: '3' })).toBe('ok')
    pass(13 * HOUR)

    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([
      { name: 'Leche entera', quantity: '3', boughtAt: iso(tap) },
    ])
  })

  it('counts in the month that ended, for the last night of the month west of UTC', async () => {
    deviceIn('America/Mexico_City')
    // 21:00 on November 30 there; in UTC it is already December.
    const { phone, clock, pass, purchases } = await setup(Date.UTC(2026, 11, 1, 3))
    phone.list().add('Leche')
    await phone.synced()

    await phone.loseSignal()
    pass(30 * MINUTE)
    const tap = phone.clock.now
    phone.list().toggle(phone.item('Leche').id)
    // 10:30 on December 1.
    pass(13 * HOUR)

    await phone.recoverSignal()
    expect(iso(clock.now)).toBe('2026-12-01T16:30:00.000Z')
    expect(await purchases()).toMatchObject([{ boughtAt: iso(tap), boughtOn: '2026-11-30' }])
  })
})

describe('an answer that was lost', () => {
  it.each([
    ['nothing else happened', false],
    ['Claude added the item again in between', true],
  ])('does not make another purchase on the retry when %s', async (_, addedAgain) => {
    const { phone, pass, purchases, addElsewhere, serverItems } = await setup()
    phone.list().add('Leche')
    await phone.synced()

    await phone.loseSignal()
    const tap = phone.clock.now
    phone.list().toggle(phone.item('Leche').id)
    pass(HOUR)
    await phone.recoverSignalForOneRequest()
    // The server did it, and the phone does not know.
    const once = await purchases()
    expect(once).toMatchObject([{ name: 'Leche', boughtAt: iso(tap) }])
    expect(phone.list().queue).toHaveLength(1)

    pass(10 * MINUTE)
    if (addedAgain) {
      await addElsewhere('Leche')
      expect(await serverItems()).toMatchObject([{ name: 'Leche', boughtAt: null }])
    }
    pass(10 * MINUTE)

    await phone.recoverSignal()
    expect(await purchases()).toEqual(once)
    expect(phone.list().items).toEqual(await serverItems())
  })
})

describe('a phone with its clock ahead', () => {
  it('does not buy in the future, and unmarking takes the purchase away', async () => {
    const { phone, clock, pass, purchases, serverItems } = await setup()
    phone.clock.now += 4 * MINUTE
    phone.list().add('Leche')
    await phone.synced()

    const { id } = phone.item('Leche')
    phone.list().toggle(id)
    await phone.synced()
    expect(await purchases()).toMatchObject([{ boughtAt: iso(clock.now) }])

    pass(MINUTE)
    phone.list().toggle(id)
    await phone.synced()
    expect(await purchases()).toEqual([])
    expect(await serverItems()).toMatchObject([{ name: 'Leche', boughtAt: null }])
  })

  it('does the same with what waited for the signal', async () => {
    const { phone, clock, pass, purchases } = await setup()
    phone.clock.now += 4 * MINUTE
    phone.list().add('Leche')
    await phone.synced()

    await phone.loseSignal()
    const { id } = phone.item('Leche')
    phone.list().toggle(id)
    pass(MINUTE)
    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ boughtAt: iso(clock.now) }])

    await phone.loseSignal()
    pass(MINUTE)
    phone.list().toggle(id)
    pass(13 * HOUR)
    await phone.recoverSignal()
    expect(await purchases()).toEqual([])
  })
})

describe('two phones', () => {
  it('keep both purchases when the old one is unmarked late, after buying it again', async () => {
    const { phone: first, secondPhone, pass, purchases, serverItems } = await setup()
    const second = await secondPhone()
    first.list().add('Leche')
    await first.synced()
    const firstTap = first.clock.now
    first.list().toggle(first.item('Leche').id)
    await first.synced()
    await second.synced()
    expect(second.item('Leche').boughtAt).toBe(iso(firstTap))

    pass(13 * HOUR)
    await first.loseSignal()
    first.list().toggle(first.item('Leche').id)
    expect(first.item('Leche').boughtAt).toBeNull()

    pass(5 * MINUTE)
    expect(second.list().add('Leche')).toMatchObject([{ outcome: 'restored' }])
    await second.synced()
    pass(30 * MINUTE)
    const secondTap = second.clock.now
    second.list().toggle(second.item('Leche').id)
    await second.synced()

    pass(10 * MINUTE)
    await first.recoverSignal()
    await second.synced()
    expect(await purchases()).toMatchObject([
      { name: 'Leche', boughtAt: iso(firstTap) },
      { name: 'Leche', boughtAt: iso(secondTap) },
    ])
    expect(first.item('Leche').boughtAt).toBeNull()
    expect(second.item('Leche').boughtAt).toBeNull()
    expect(await serverItems()).toMatchObject([{ name: 'Leche', boughtAt: null }])
  })
})
