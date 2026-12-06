import { beforeEach, describe, expect, it, vi } from 'vitest'
import { install, watchInstall } from './install'
import { type BeforeInstallPromptEvent, usePwa } from './state'

const initial = usePwa.getState()

function fakeWindow({ standalone = false, iPhone = false } = {}) {
  return Object.assign(new EventTarget(), {
    matchMedia: (query: string) =>
      ({ matches: standalone && query === '(display-mode: standalone)' }) as MediaQueryList,
    navigator: { standalone: iPhone ? true : undefined } as Navigator & { standalone?: boolean },
  })
}

/** What Chrome sends when it can install the app, answered as the person will. */
function offer(outcome: 'accepted' | 'dismissed') {
  const prompt = vi.fn(async () => {})
  const event = Object.assign(new Event('beforeinstallprompt'), {
    prompt,
    userChoice: Promise.resolve({ outcome }),
  }) satisfies BeforeInstallPromptEvent
  return { event, prompt }
}

beforeEach(() => {
  usePwa.setState(initial, true)
})

describe('installing the app', () => {
  it('knows when it already runs installed', () => {
    watchInstall(fakeWindow())()
    expect(usePwa.getState().installed).toBe(false)
    watchInstall(fakeWindow({ standalone: true }))()
    expect(usePwa.getState().installed).toBe(true)
    usePwa.setState({ installed: false })
    watchInstall(fakeWindow({ iPhone: true }))()
    expect(usePwa.getState().installed).toBe(true)
  })

  it('keeps the offer of the browser, and opens it once', async () => {
    const win = fakeWindow()
    const stop = watchInstall(win)
    expect(await install()).toBe(false)

    const { event, prompt } = offer('accepted')
    win.dispatchEvent(event)
    expect(usePwa.getState().installOffer).toBe(event)
    expect(await install()).toBe(true)
    expect(prompt).toHaveBeenCalledOnce()
    expect(usePwa.getState().installOffer).toBeNull()
    expect(await install()).toBe(false)

    win.dispatchEvent(new Event('appinstalled'))
    expect(usePwa.getState().installed).toBe(true)
    stop()
  })

  it('says when the person said no', async () => {
    const win = fakeWindow()
    const stop = watchInstall(win)
    win.dispatchEvent(offer('dismissed').event)
    expect(await install()).toBe(false)
    expect(usePwa.getState()).toMatchObject({ installOffer: null, installed: false })
    stop()
  })

  it('stops following the browser when asked', () => {
    const win = fakeWindow()
    watchInstall(win)()
    win.dispatchEvent(offer('accepted').event)
    win.dispatchEvent(new Event('appinstalled'))
    expect(usePwa.getState()).toMatchObject({ installOffer: null, installed: false })
  })
})
