import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, listApi, REQUEST_TIMEOUT_MS, send } from './api'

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
