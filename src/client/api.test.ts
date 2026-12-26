import { afterEach, describe, expect, it, vi } from 'vitest'
import { TIME_ZONE_HEADER } from '../shared/timezone'
import { ApiError, historyApi, listApi, REQUEST_TIMEOUT_MS, send } from './api'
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

afterEach(() => {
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
