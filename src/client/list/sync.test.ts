import { afterEach, describe, expect, it, vi } from 'vitest'
import { keepInSync, REFRESH_EVERY_MS } from './sync'

function setup({ online = true, visible = true } = {}) {
  const list = { retry: vi.fn(), connectionLost: vi.fn(), connectionBack: vi.fn() }
  const win = Object.assign(new EventTarget(), {
    navigator: { onLine: online },
  }) as unknown as Window
  const doc = Object.assign(new EventTarget(), {
    visibilityState: visible ? 'visible' : 'hidden',
  }) as unknown as Document & { visibilityState: DocumentVisibilityState }
  const stop = keepInSync({ getState: () => list }, win, doc)
  const show = (state: DocumentVisibilityState) => {
    doc.visibilityState = state
    doc.dispatchEvent(new Event('visibilitychange'))
  }
  return { list, win, doc, stop, show }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('keeping the open list in step', () => {
  it('sends what waits as soon as the connection or the app is back', () => {
    const { list, win, show, stop } = setup()
    win.dispatchEvent(new Event('online'))
    expect(list.connectionBack).toHaveBeenCalledTimes(1)
    show('hidden')
    expect(list.retry).not.toHaveBeenCalled()
    show('visible')
    expect(list.retry).toHaveBeenCalledTimes(1)
    stop()
  })

  it('says at once when the connection goes, also if it was gone when opening', () => {
    const { list, win, stop } = setup()
    expect(list.connectionLost).not.toHaveBeenCalled()
    win.dispatchEvent(new Event('offline'))
    expect(list.connectionLost).toHaveBeenCalledOnce()
    stop()
    expect(setup({ online: false }).list.connectionLost).toHaveBeenCalledOnce()
  })

  it('asks for what changed elsewhere every 15 s, only while the app is in view', () => {
    vi.useFakeTimers()
    const { list, show, stop } = setup()
    vi.advanceTimersByTime(REFRESH_EVERY_MS - 1)
    expect(list.retry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(list.retry).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(REFRESH_EVERY_MS)
    expect(list.retry).toHaveBeenCalledTimes(2)

    show('hidden')
    vi.advanceTimersByTime(REFRESH_EVERY_MS * 4)
    expect(list.retry).toHaveBeenCalledTimes(2)
    stop()
  })

  it('stops following when asked', () => {
    vi.useFakeTimers()
    const { list, win, show, stop } = setup()
    stop()
    win.dispatchEvent(new Event('online'))
    win.dispatchEvent(new Event('offline'))
    show('visible')
    vi.advanceTimersByTime(REFRESH_EVERY_MS * 2)
    expect(list.retry).not.toHaveBeenCalled()
    expect(list.connectionBack).not.toHaveBeenCalled()
    expect(list.connectionLost).not.toHaveBeenCalled()
  })
})
