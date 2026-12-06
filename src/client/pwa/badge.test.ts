import { describe, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { Item } from '../../shared/item'
import type { ListState } from '../list/store'
import { showBadge, watchBadge } from './badge'

const T0 = '2026-12-05T12:00:00.000Z'

function item(name: string, bought = false): Item {
  return {
    id: name,
    name,
    quantity: '',
    section: 'aisles',
    boughtAt: bought ? T0 : null,
    createdAt: T0,
    updatedAt: T0,
  }
}

function fakeNavigator() {
  return {
    setAppBadge: vi.fn(async (_count?: number) => {}),
    clearAppBadge: vi.fn(async () => {}),
  }
}

/** A list store with only what the badge reads. */
function fakeList(status: ListState['status'], items: Item[] = []) {
  // The badge reads `status` and `items` only; the rest of the store is not needed.
  return createStore<ListState>(() => ({ status, items }) as unknown as ListState)
}

describe('the badge', () => {
  it('shows how many things are left, and clears itself at none', () => {
    const nav = fakeNavigator()
    showBadge(3, nav)
    expect(nav.setAppBadge).toHaveBeenLastCalledWith(3)
    showBadge(0, nav)
    expect(nav.clearAppBadge).toHaveBeenCalledOnce()
  })

  it('does nothing where the browser does not allow it', async () => {
    expect(() => showBadge(3, {})).not.toThrow()
    const refused = {
      setAppBadge: vi.fn(() => Promise.reject(new DOMException('No.', 'NotAllowedError'))),
      clearAppBadge: vi.fn(() => Promise.reject(new DOMException('No.', 'NotAllowedError'))),
    }
    showBadge(3, refused)
    showBadge(0, refused)
    // A refusal is not an error of the app (Vitest fails on unhandled rejections).
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(refused.setAppBadge).toHaveBeenCalledOnce()
  })

  it('follows the list: what is left once loaded, and nothing after leaving', () => {
    const nav = fakeNavigator()
    const list = fakeList('loading')
    const stop = watchBadge(list, nav)
    expect(nav.setAppBadge).not.toHaveBeenCalled()
    expect(nav.clearAppBadge).not.toHaveBeenCalled()

    list.setState({ status: 'ready', items: [item('Leche'), item('Pan'), item('Café', true)] })
    expect(nav.setAppBadge).toHaveBeenLastCalledWith(2)
    // The same count is not sent again.
    list.setState({ items: [item('Leche'), item('Pan', true), item('Café')] })
    expect(nav.setAppBadge).toHaveBeenCalledOnce()
    list.setState({ items: [item('Leche')] })
    expect(nav.setAppBadge).toHaveBeenLastCalledWith(1)

    // Out of the account: the list is forgotten, and so is the badge.
    list.setState({ status: 'idle', items: [] })
    expect(nav.clearAppBadge).toHaveBeenCalledOnce()

    stop()
    list.setState({ status: 'ready', items: [item('Leche')] })
    expect(nav.setAppBadge).toHaveBeenCalledTimes(2)
  })

  it('leaves the badge alone until the list has been seen', () => {
    const nav = fakeNavigator()
    watchBadge(fakeList('idle'), nav)()
    watchBadge(fakeList('error'), nav)()
    expect(nav.setAppBadge).not.toHaveBeenCalled()
    expect(nav.clearAppBadge).not.toHaveBeenCalled()
  })
})
