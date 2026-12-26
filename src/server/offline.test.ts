// The real queue of the client (list/store.ts with api.ts) against the real
// server and its database, with nothing pretended in between: only the
// signal, the clocks and where the phone keeps things belong to the test.

import { AsyncLocalStorage } from 'node:async_hooks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listApi, REQUEST_TIMEOUT_MS } from '../client/api'
import { createListStore } from '../client/list/store'
import { memoryStorage } from '../client/test/storage'
import type { ListSnapshot } from '../shared/item'
import { Lists } from './domain/list'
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

/**
 * What becomes of a request that does reach the server: its answer comes, is
 * lost, or stops halfway through the body, with an error or without a word.
 */
type Fate = 'answered' | 'lost' | 'broken' | 'stalled'

/** An answer with its headers and only half of its body. */
async function halfOf(res: Response, fate: 'broken' | 'stalled', signal?: AbortSignal | null) {
  const bytes = new Uint8Array(await res.arrayBuffer())
  let started = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener('abort', () => controller.error(signal.reason))
    },
    pull(controller) {
      if (!started) {
        started = true
        controller.enqueue(bytes.slice(0, bytes.length / 2))
      } else if (fate === 'broken') {
        controller.error(new TypeError('terminated'))
      } else {
        // Nothing else comes: only the time limit of the client ends it.
        vi.advanceTimersByTime(REQUEST_TIMEOUT_MS)
      }
    },
  })
  return new Response(body, { status: res.status, headers: res.headers })
}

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
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A phone with the app open, the session of `cookie`, and its own signal, clock and storage. */
async function makePhone(app: TestApp['app'], cookie: string, now: number) {
  const clock = { now }
  const storage = memoryStorage()
  let signal: 'on' | 'off' = 'on'
  /** With the signal back only for a moment: the requests that still get there. */
  let fates: Fate[] = []
  let brief = false
  /** Requests the store has not finished with. */
  let pending = 0

  const send: Fetch = async (input, init) => {
    if (signal === 'off') throw new TypeError('Failed to fetch')
    const fate = fates.shift() ?? 'answered'
    if (fates.length === 0 && brief) signal = 'off'
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    const res = await app.request(String(input), { ...init, headers })
    if (fate === 'lost') throw new TypeError('Failed to fetch')
    return fate === 'answered' ? res : halfOf(res, fate, init?.signal)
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
      brief = false
      list().connectionBack()
      await synced()
    },
    /** The signal is back only for these requests to get there, and then gone again. */
    async recoverSignalFor(...requests: Fate[]) {
      await idle()
      signal = 'on'
      brief = true
      fates = [...requests]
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
    /** The same, opened where there is signal: the list comes before what waits goes. */
    async reopenWithSignal() {
      await idle()
      list().reset()
      signal = 'on'
      brief = false
      store = start()
      await synced()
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

  /** A change made elsewhere (Claude), straight to the server. */
  async function elsewhere(method: string, path: string, body?: unknown) {
    const res = await app.request(path, jsonInit(method, body, { cookie }))
    expect(res.status).toBe(200)
  }

  async function serverItems() {
    const res = await app.request('/api/list', { headers: { cookie } })
    return ((await res.json()) as ListSnapshot).items
  }

  async function serverItem(name: string) {
    const item = (await serverItems()).find((candidate) => candidate.name === name)
    if (!item) throw new Error(`${name} is not on the server`)
    return item
  }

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
    addElsewhere: (name: string) => elsewhere('POST', '/api/items', { items: [{ name }] }),
    async buyElsewhere(name: string) {
      await elsewhere('PATCH', `/api/items/${(await serverItem(name)).id}`, { bought: true })
    },
    async removeElsewhere(name: string) {
      await elsewhere('DELETE', `/api/items/${(await serverItem(name)).id}`)
    },
    /** What Claude does with several names at once: a single change of the list. */
    async buyTogetherElsewhere(...names: string[]) {
      const [list] = await sql.query<{ id: string }>('SELECT id FROM lists')
      await new Lists(sql, () => clock.now).markByName(list?.id ?? '', names, true)
    },
    clearElsewhere: () => elsewhere('POST', '/api/list/clear', { scope: 'all' }),
    serverItems,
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
    await phone.recoverSignalFor('lost')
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

/** The ways an answer does not arrive, with the app open or closed until the retry. */
const LOST_ANSWERS: Array<[string, Fate, boolean]> = [
  ['are lost', 'lost', false],
  ['are lost, and the app is closed each time', 'lost', true],
  ['break halfway through the body', 'broken', false],
  ['stop halfway through the body, without an error', 'stalled', false],
]

/** What gets there of a mark and of taking it back, before the signal stays. */
const UNMARKED: Array<[string, Fate[]]> = [
  ['at once', []],
  ['after losing the answer to the mark', ['lost']],
  ['after losing the answer to going back to pending', ['answered', 'lost']],
]

/** What is left to the time limit of the client goes by at once. */
function hurryTimers(fate: Fate) {
  if (fate === 'stalled') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
}

describe('added and marked without signal, when Claude had added it too', () => {
  /** Claude's is on the server and the phone does not know; its own waits, marked. */
  async function addedTwice() {
    const test = await setup()
    const { phone, pass, addElsewhere, serverItems } = test
    await phone.loseSignal()
    await addElsewhere('Leche')
    const [claudes] = await serverItems()
    pass(HOUR)
    phone.list().add('Leche')
    pass(MINUTE)
    const tap = phone.clock.now
    phone.list().toggle(phone.item('Leche').id)
    expect(phone.item('Leche').id).not.toBe(claudes?.id)
    expect(phone.list().queue.map(({ op }) => op.kind)).toEqual(['add', 'update'])

    /** One item, the one Claude added, bought at the tap; and one purchase, of then. */
    async function expectBoughtOnce() {
      const items = await serverItems()
      expect(items).toMatchObject([{ id: claudes?.id, name: 'Leche', boughtAt: iso(tap) }])
      expect(phone.list().items).toEqual(items)
      expect(await test.purchases()).toEqual([
        { name: 'Leche', quantity: '', boughtAt: iso(tap), boughtOn: '2026-12-05' },
      ])
    }
    return { ...test, tap, expectBoughtOnce }
  }

  it.each([
    ['the app stays open', 'open'],
    ['the app is closed and opened again', 'closed'],
    ['the app is closed, and opened with signal', 'closed until the signal'],
  ])('is one item and one purchase when %s', async (_, app) => {
    const { phone, pass, expectBoughtOnce } = await addedTwice()
    if (app === 'closed') await phone.reopen()
    pass(13 * HOUR)
    if (app === 'closed until the signal') await phone.reopenWithSignal()
    else await phone.recoverSignal()
    await expectBoughtOnce()
  })

  it.each(LOST_ANSWERS)('is still one when the answers %s', async (_, fate, closed) => {
    const { phone, pass, purchases, expectBoughtOnce } = await addedTwice()
    hurryTimers(fate)
    await phone.recoverSignalFor(fate)
    expect(phone.list().queue).toHaveLength(2)
    if (closed) await phone.reopen()
    pass(MINUTE)
    await phone.recoverSignalFor('answered', fate)
    // The server has the purchase, and the phone does not know.
    expect(await purchases()).toHaveLength(1)
    expect(phone.list().queue).toHaveLength(1)
    if (closed) await phone.reopen()
    pass(13 * HOUR)
    await phone.recoverSignal()
    await expectBoughtOnce()
  })

  it('goes on with the id of the other when the app is closed after adding it', async () => {
    const { phone, purchases, expectBoughtOnce } = await addedTwice()
    await phone.recoverSignalFor('answered')
    expect(phone.list().queue).toHaveLength(1)
    expect(await purchases()).toEqual([])
    await phone.reopen()
    await phone.recoverSignal()
    await expectBoughtOnce()
  })

  it('has what was changed after marking it', async () => {
    const { phone, tap, pass, purchases, serverItems } = await addedTwice()
    pass(5 * MINUTE)
    const change = { name: 'Leche entera', quantity: '3' }
    expect(phone.list().update(phone.item('Leche').id, change)).toBe('ok')
    phone.list().add('Pan')
    await phone.reopen()
    pass(13 * HOUR)
    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ ...change, boughtAt: iso(tap) }])
    expect(await serverItems()).toMatchObject([
      { ...change, boughtAt: iso(tap) },
      { name: 'Pan', boughtAt: null },
    ])
    expect(phone.list().items).toEqual(await serverItems())
  })

  it('keeps the purchase when Claude removes it before the mark arrives', async () => {
    const { phone, tap, pass, purchases, removeElsewhere, serverItems } = await addedTwice()
    await phone.recoverSignalFor('answered')
    await removeElsewhere('Leche')
    pass(13 * HOUR)
    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ name: 'Leche', boughtAt: iso(tap) }])
    expect(await serverItems()).toEqual([])
    expect(phone.list().items).toEqual([])
  })
})

describe.each([
  ['Claude removed it', 'remove'],
  ['Claude emptied the list', 'clear'],
])('marked without signal, when %s', (_, how) => {
  /** The phone has 2 of milk and no signal; `takeAway` leaves the server without it. */
  async function removedMeanwhile({ bought = false } = {}) {
    const test = await setup()
    const { phone, pass } = test
    phone.list().add('2 Leche')
    await phone.synced()
    await phone.loseSignal()

    async function takeAway() {
      if (bought) await test.buyElsewhere('Leche')
      if (how === 'remove') await test.removeElsewhere('Leche')
      else await test.clearElsewhere()
      expect(await test.serverItems()).toEqual([])
    }
    /** Marks it on the phone, and says when. */
    function mark() {
      const tap = phone.clock.now
      phone.list().toggle(phone.item('Leche').id)
      return tap
    }
    /** Everything arrived, and the milk did not come back. */
    async function expectGone() {
      expect(await test.serverItems()).toEqual([])
      expect(phone.list().items).toEqual([])
    }
    pass(HOUR)
    return { ...test, takeAway, mark, expectGone }
  }

  it.each([
    ['the app stays open', 'open'],
    ['the app is closed and opened again', 'closed'],
    ['the app is closed, and opened with signal', 'closed until the signal'],
  ])('keeps the purchase, with the moment of the tap, when %s', async (_, app) => {
    const { phone, pass, purchases, takeAway, mark, expectGone } = await removedMeanwhile()
    const tap = mark()
    pass(MINUTE)
    await takeAway()
    if (app === 'closed') await phone.reopen()
    pass(13 * HOUR)
    if (app === 'closed until the signal') await phone.reopenWithSignal()
    else await phone.recoverSignal()
    expect(await purchases()).toEqual([
      { name: 'Leche', quantity: '2', boughtAt: iso(tap), boughtOn: '2026-12-05' },
    ])
    await expectGone()
  })

  it.each(LOST_ANSWERS)('keeps one when the answers %s', async (_, fate, closed) => {
    const { phone, pass, purchases, takeAway, mark, expectGone } = await removedMeanwhile()
    const tap = mark()
    await takeAway()
    hurryTimers(fate)
    for (let tries = 0; tries < 2; tries++) {
      pass(HOUR)
      await phone.recoverSignalFor(fate)
      expect(await purchases()).toMatchObject([{ quantity: '2', boughtAt: iso(tap) }])
      expect(phone.list().queue).toHaveLength(1)
      if (closed) await phone.reopen()
    }
    pass(13 * HOUR)
    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ quantity: '2', boughtAt: iso(tap) }])
    await expectGone()
  })

  it('keeps one when it was removed between the mark and its retry', async () => {
    const { phone, pass, purchases, takeAway, mark, expectGone } = await removedMeanwhile()
    const tap = mark()
    pass(HOUR)
    await phone.recoverSignalFor('lost')
    await takeAway()
    pass(13 * HOUR)
    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ quantity: '2', boughtAt: iso(tap) }])
    await expectGone()
  })

  it('has what was changed after marking it, and the rest of the queue goes on', async () => {
    const { phone, pass, purchases, takeAway, mark, serverItems } = await removedMeanwhile()
    const tap = mark()
    pass(5 * MINUTE)
    const change = { name: 'Leche entera', quantity: '3' }
    expect(phone.list().update(phone.item('Leche').id, change)).toBe('ok')
    phone.list().add('Pan')
    await takeAway()
    await phone.recoverSignalFor('answered', 'lost')
    expect(phone.list().queue).toHaveLength(2)
    await phone.reopen()
    pass(13 * HOUR)
    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ ...change, boughtAt: iso(tap) }])
    expect(await serverItems()).toMatchObject([{ name: 'Pan', boughtAt: null }])
    expect(phone.list().items).toEqual(await serverItems())
  })

  it.each(UNMARKED)('leaves no purchase when it was unmarked too, sent %s', async (_, fates) => {
    const { phone, pass, purchases, takeAway, mark, expectGone } = await removedMeanwhile()
    mark()
    pass(5 * MINUTE)
    phone.list().toggle(phone.item('Leche').id)
    expect(phone.list().queue).toHaveLength(2)
    await takeAway()
    if (fates.length > 0) await phone.recoverSignalFor(...fates)
    pass(13 * HOUR)
    await phone.recoverSignal()
    expect(await purchases()).toEqual([])
    await expectGone()
  })

  it.each([
    ['before', -1],
    ['after', 1],
  ])('is one purchase when it was marked %s Claude marked it too', async (_, order) => {
    const test = await removedMeanwhile({ bought: true })
    const { phone, clock, pass, purchases, takeAway, mark, expectGone } = test
    if (order < 0) {
      mark()
      pass(HOUR)
    }
    const claudes = clock.now
    await takeAway()
    if (order > 0) {
      pass(HOUR)
      mark()
    }
    pass(13 * HOUR)
    await phone.recoverSignalFor('lost')
    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ quantity: '2', boughtAt: iso(claudes) }])
    await expectGone()
  })

  it('does not touch the same name added again meanwhile', async () => {
    const test = await removedMeanwhile()
    const { phone, pass, purchases, takeAway, mark, serverItems } = test
    const tap = mark()
    await takeAway()
    await test.addElsewhere('Leche')
    pass(13 * HOUR)
    await phone.recoverSignal()
    expect(await purchases()).toMatchObject([{ quantity: '2', boughtAt: iso(tap) }])
    expect(await serverItems()).toMatchObject([{ name: 'Leche', quantity: '', boughtAt: null }])
    expect(phone.list().items).toEqual(await serverItems())
  })
})

describe('the same thing done here and, together with more, elsewhere', () => {
  /** A phone with three things in its list, now without signal. */
  async function away() {
    const test = await setup()
    test.phone.list().add('Leche, Pan, Huevos')
    await test.phone.synced()
    await test.phone.loseSignal()
    return test
  }

  it.each([
    ['only marked', []],
    ['with something added that was already there', ['Huevos']],
  ])('shows all that was marked: %s', async (_, added) => {
    const { phone, purchases, buyTogetherElsewhere } = await away()
    for (const name of added) phone.list().add(name)
    phone.list().toggle(phone.item('Leche').id)
    await buyTogetherElsewhere('Leche', 'Pan')

    await phone.recoverSignal()
    expect(phone.item('Pan').boughtAt).not.toBeNull()
    expect(phone.item('Leche').boughtAt).not.toBeNull()
    expect(phone.item('Huevos').boughtAt).toBeNull()
    expect(await purchases()).toHaveLength(2)
  })

  it('leaves nothing on screen that is no longer there', async () => {
    const { phone, clearElsewhere } = await away()
    phone.list().remove(phone.item('Leche').id)
    await clearElsewhere()
    await phone.recoverSignal()
    expect(phone.list().items).toEqual([])
  })
})
