import { afterEach, describe, expect, it, vi } from 'vitest'
import { TIME_ZONE_HEADER } from '../shared/timezone'
import {
  ApiError,
  authApi,
  historyApi,
  listApi,
  REQUEST_TIMEOUT_MS,
  send,
  setUnauthorizedHandler,
} from './api'
import { jsonResponse, mockApi } from './test/fetch'

/** A fetch that never answers on its own, only when it is aborted. */
function hangingFetch() {
  return vi.fn(
    (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (signal?.aborted) reject(signal.reason)
        signal?.addEventListener('abort', () => reject(signal.reason))
      }),
  )
}

/**
 * A fetch whose answer starts to arrive and stops halfway through the body.
 * As in the browser, aborting the request breaks the body too. `cut` breaks
 * it as a lost connection does.
 */
function halfwayFetch(status = 200) {
  let body: ReadableStreamDefaultController<Uint8Array> | undefined
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        body = controller
        controller.enqueue(new TextEncoder().encode('{"revision":'))
        signal?.addEventListener('abort', () => controller.error(signal.reason))
      },
    })
    return new Response(stream, { status, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { cut: () => body?.error(new TypeError('network error')) }
}

/** The error a request ends with; undefined while it waits. */
function watch(request: Promise<unknown>) {
  const seen: { error: unknown } = { error: undefined }
  request.then(
    () => {
      seen.error = 'It answered.'
    },
    (error: unknown) => {
      seen.error = error
    },
  )
  return seen
}

afterEach(() => {
  setUnauthorizedHandler(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('requests to the server', () => {
  it('takes an answer that never comes as no connection', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', hangingFetch())
    const result = listApi.get(3).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1)
    let settled = false
    void result.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    const error = await result
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 0, code: 'network' })
  })

  it('stops when the caller asks, and says so as it is', async () => {
    vi.stubGlobal('fetch', hangingFetch())
    const caller = new AbortController()
    const result = send('GET', '/list', undefined, { signal: caller.signal })
    caller.abort(new DOMException('Ya no.', 'AbortError'))
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })

    const late = new AbortController()
    late.abort()
    await expect(
      send('GET', '/list', undefined, { signal: late.signal }),
    ).rejects.not.toBeInstanceOf(ApiError)
  })
})

describe('an answer cut halfway', () => {
  it.each([
    ['the list', () => listApi.get(3)],
    ['a change', () => listApi.update('a', { bought: true })],
  ])('is no connection when the rest never comes: %s', async (_what, ask) => {
    vi.useFakeTimers()
    halfwayFetch()
    const seen = watch(ask())
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1)
    expect(seen.error).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(seen.error).toBeInstanceOf(ApiError)
    expect(seen.error).toMatchObject({ status: 0, code: 'network' })
  })

  it('is no connection when the body breaks, without waiting for the limit', async () => {
    vi.useFakeTimers()
    const { cut } = halfwayFetch()
    const seen = watch(listApi.update('a', { bought: true }))
    await vi.advanceTimersByTimeAsync(10)
    expect(seen.error).toBeUndefined()
    cut()
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.error).toBeInstanceOf(ApiError)
    expect(seen.error).toMatchObject({ status: 0, code: 'network' })
  })

  it.each([200, 503])('ends with the error of the caller who stops it (%i)', async (status) => {
    vi.useFakeTimers()
    halfwayFetch(status)
    const caller = new AbortController()
    const seen = watch(historyApi.month('2026-11', { signal: caller.signal }))
    await vi.advanceTimersByTimeAsync(10)
    expect(seen.error).toBeUndefined()
    const reason = new DOMException('Ya no.', 'AbortError')
    caller.abort(reason)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.error).toBe(reason)
  })

  it('keeps the status of an error, whether its body stops or breaks', async () => {
    vi.useFakeTimers()
    halfwayFetch(503)
    const stopped = watch(listApi.get())
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
    expect(stopped.error).toBeInstanceOf(ApiError)
    expect(stopped.error).toMatchObject({ status: 503, code: 'server_error' })

    const { cut } = halfwayFetch(404)
    const broken = watch(listApi.update('a', { bought: true }))
    await vi.advanceTimersByTimeAsync(10)
    cut()
    await vi.advanceTimersByTimeAsync(0)
    expect(broken.error).toBeInstanceOf(ApiError)
    expect(broken.error).toMatchObject({ status: 404 })
  })
})

describe('the body of an answer', () => {
  const page = (status: number) =>
    new Response('<!doctype html><title>Wi-Fi</title>', {
      status,
      headers: { 'content-type': 'text/html' },
    })

  it('that is not JSON is no connection: the portal of a Wi-Fi answered', async () => {
    mockApi({ 'PATCH /api/items/:id': () => page(200), 'GET /api/list': () => page(200) })
    for (const result of [listApi.update('a', { bought: true }), listApi.get()]) {
      const error = await result.catch((failure: unknown) => failure)
      expect(error).toBeInstanceOf(ApiError)
      expect(error).toMatchObject({ status: 0, code: 'network' })
    }
  })

  it('that is not JSON keeps the status of an error, and a lost session is told', async () => {
    const expired = vi.fn()
    setUnauthorizedHandler(expired)
    mockApi({ 'GET /api/list': () => page(502), 'PATCH /api/items/:id': () => page(401) })
    await expect(listApi.get()).rejects.toMatchObject({ status: 502, code: 'server_error' })
    expect(expired).not.toHaveBeenCalled()
    await expect(listApi.update('a', { bought: true })).rejects.toMatchObject({ status: 401 })
    expect(expired).toHaveBeenCalledOnce()
  })

  it('of an error says what happened', async () => {
    mockApi({
      'PATCH /api/items/:id': () => jsonResponse({ error: 'Ya no está.', code: 'not_found' }, 404),
    })
    await expect(listApi.update('a', { bought: true })).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
      message: 'Ya no está.',
    })
  })

  it('is not expected in a 204 or a 304', async () => {
    mockApi({
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      'GET /api/list': () => new Response(null, { status: 304 }),
    })
    await expect(authApi.logout()).resolves.toBeUndefined()
    await expect(listApi.get(3)).resolves.toBeNull()
  })
})

describe('when a request ends', () => {
  it.each([
    ['well', () => jsonResponse({ times: 3 })],
    ['with an error', () => jsonResponse({ error: 'No.', code: 'server_error' }, 500)],
    ['with a body that is not JSON', () => new Response('<html>')],
    [
      'without a connection',
      () => {
        throw new TypeError('Failed to fetch')
      },
    ],
  ])('%s, neither the limit nor the listener of the caller stays', async (_how, answer) => {
    vi.useFakeTimers()
    mockApi({ 'GET /api/purchases': answer })
    const { signal } = new AbortController()
    const added = vi.spyOn(signal, 'addEventListener')
    const removed = vi.spyOn(signal, 'removeEventListener')
    await historyApi.month(undefined, { signal }).catch(() => undefined)
    expect(vi.getTimerCount()).toBe(0)
    expect(added).toHaveBeenCalledOnce()
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]?.[1])
  })
})

describe('the history', () => {
  it('asks for a month, or for the current one without saying which', async () => {
    const { fetchMock } = mockApi({ 'GET /api/purchases': () => jsonResponse({ times: 3 }) })
    await expect(historyApi.month('2026-11')).resolves.toEqual({ times: 3 })
    await historyApi.month()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/purchases?month=2026-11',
      '/api/purchases',
    ])
  })

  it('asks for a product by its name or by a text, whatever they have inside', async () => {
    const { fetchMock } = mockApi({
      'GET /api/purchases/product': () => jsonResponse({ times: 2 }),
    })
    await expect(historyApi.product({ name: 'Half & half 50%+' })).resolves.toEqual({ times: 2 })
    await historyApi.product({ search: 'café #1' })
    const urls = fetchMock.mock.calls.map(([url]) => new URL(String(url), 'http://localhost'))
    expect(urls.map((url) => [url.pathname, [...url.searchParams]])).toEqual([
      ['/api/purchases/product', [['name', 'Half & half 50%+']]],
      ['/api/purchases/product', [['search', 'café #1']]],
    ])
  })

  it.each([
    ['a month', (signal: AbortSignal) => historyApi.month('2026-11', { signal })],
    ['a product', (signal: AbortSignal) => historyApi.product({ name: 'Café' }, { signal })],
  ])('stops asking for %s when the caller asks', async (_what, ask) => {
    vi.stubGlobal('fetch', hangingFetch())
    const caller = new AbortController()
    const result = ask(caller.signal)
    caller.abort(new DOMException('Ya no.', 'AbortError'))
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('the time zone of the device', () => {
  /** What the browser says its time zone is; undefined: it does not know. */
  function deviceIn(timeZone: string | undefined) {
    const options = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' }).resolvedOptions()
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...options,
      timeZone: timeZone as string,
    })
  }

  const routes = {
    'GET /api/list': () => jsonResponse({ revision: 0, items: [] }),
    'POST /api/items': () => jsonResponse({ revision: 1, results: [] }),
    'PATCH /api/items/:id': () => jsonResponse({ revision: 1, item: {} }),
    'DELETE /api/items/:id': () => jsonResponse({ revision: 1 }),
    'POST /api/list/clear': () => jsonResponse({ revision: 1, removed: 0 }),
  }

  it('goes when asking for the list and when changing an item', async () => {
    deviceIn('America/New_York')
    const { calls } = mockApi(routes)
    await listApi.get()
    await listApi.get(3)
    await listApi.update('a', { bought: true })
    expect(calls.map((call) => [call.key, call.headers[TIME_ZONE_HEADER]])).toEqual([
      ['GET /api/list', 'America/New_York'],
      ['GET /api/list', 'America/New_York'],
      ['PATCH /api/items/a', 'America/New_York'],
    ])
    expect(calls.map((call) => call.headers['if-none-match'])).toEqual([
      undefined,
      '"3"',
      undefined,
    ])
    // The body is only the change, and still JSON for the server.
    expect(calls[2]).toMatchObject({
      body: { bought: true },
      headers: { 'content-type': 'application/json' },
    })
  })

  it('is read on every request: the phone can travel', async () => {
    const { calls } = mockApi(routes)
    deviceIn('America/New_York')
    await listApi.get()
    await listApi.update('a', { bought: true })
    deviceIn('Europe/Madrid')
    await listApi.get()
    await listApi.update('a', { bought: false })
    expect(calls.map((call) => call.headers[TIME_ZONE_HEADER])).toEqual([
      'America/New_York',
      'America/New_York',
      'Europe/Madrid',
      'Europe/Madrid',
    ])
  })

  it('is left out when the browser does not say it, and the request goes all the same', async () => {
    const { calls } = mockApi(routes)
    deviceIn(undefined)
    await listApi.get(3)
    await listApi.update('a', { bought: true })
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(() => {
      throw new RangeError('Unsupported time zone')
    })
    await listApi.get(3)
    await listApi.update('a', { bought: true })
    expect(calls).toHaveLength(4)
    for (const call of calls) expect(call.headers).not.toHaveProperty(TIME_ZONE_HEADER)
    expect(calls[2]?.headers['if-none-match']).toBe('"3"')
  })

  it('does not go in the other changes', async () => {
    deviceIn('America/New_York')
    const { calls } = mockApi(routes)
    await listApi.add([{ name: 'Pan' }])
    await listApi.remove('a')
    await listApi.clear('bought')
    expect(calls).toHaveLength(3)
    for (const call of calls) expect(call.headers).not.toHaveProperty(TIME_ZONE_HEADER)
  })
})
