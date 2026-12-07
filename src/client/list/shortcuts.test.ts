import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isTyping, type Shortcut, shortcutFor, somethingOnTop, useShortcuts } from './shortcuts'

/** A key press as `shortcutFor` reads it, on the page itself unless said otherwise. */
function press(key: string, extra: Partial<Parameters<typeof shortcutFor>[0]> = {}) {
  return shortcutFor({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: document.body,
    ...extra,
  })
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  document.body.append(node)
  return node
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('shortcutFor', () => {
  it('knows the keys of the list', () => {
    const cases: Array<[string, Shortcut]> = [
      ['/', 'add'],
      ['n', 'add'],
      ['N', 'add'],
      ['ArrowDown', 'next'],
      ['ArrowUp', 'previous'],
      ['e', 'edit'],
      ['E', 'edit'],
      ['Delete', 'delete'],
      ['Backspace', 'delete'],
      ['?', 'help'],
    ]
    for (const [key, shortcut] of cases) expect(press(key), key).toBe(shortcut)
  })

  it('leaves the other keys alone, Space included (it marks the focused row by itself)', () => {
    for (const key of [' ', 'Enter', 'Escape', 'Tab', 'a', 'x', 'ArrowLeft', 'Home'])
      expect(press(key), key).toBeNull()
  })

  it('never acts with Ctrl, Cmd or Alt, but lets Shift through («?», «/»)', () => {
    expect(press('e', { ctrlKey: true })).toBeNull()
    expect(press('n', { metaKey: true })).toBeNull()
    expect(press('Delete', { altKey: true })).toBeNull()
    expect(press('?', { shiftKey: true } as Partial<KeyboardEvent>)).toBe('help')
  })

  it('never acts while typing: text fields, text areas, selects and contenteditable', () => {
    const targets = [
      element('input'),
      element('input', { type: 'email' }),
      element('input', { type: 'password' }),
      element('input', { type: 'search' }),
      element('textarea'),
      element('select'),
      element('div', { contenteditable: 'true' }),
      element('div', { contenteditable: '' }),
    ]
    const inside = element('div', { contenteditable: 'true' }).appendChild(
      document.createElement('span'),
    )
    for (const target of [...targets, inside]) {
      for (const key of ['/', 'n', 'e', 'Delete', 'Backspace', '?', 'ArrowDown'])
        expect(press(key, { target }), `${key} in ${target.outerHTML}`).toBeNull()
    }
  })

  it('acts on buttons, checkboxes and the page itself', () => {
    expect(press('e', { target: element('button') })).toBe('edit')
    expect(press('Delete', { target: element('input', { type: 'checkbox' }) })).toBe('delete')
    expect(press('e', { target: element('div', { contenteditable: 'false' }) })).toBe('edit')
    expect(press('?', { target: null })).toBe('help')
  })

  it('lets only the arrows repeat when held down', () => {
    expect(press('ArrowDown', { repeat: true })).toBe('next')
    expect(press('ArrowUp', { repeat: true })).toBe('previous')
    expect(press('Delete', { repeat: true })).toBeNull()
    expect(press('e', { repeat: true })).toBeNull()
  })

  it('stays out of what is already handled, and of a word being composed', () => {
    expect(press('ArrowDown', { defaultPrevented: true })).toBeNull()
    expect(press('n', { isComposing: true })).toBeNull()
  })
})

describe('isTyping', () => {
  it('tells text fields from the rest', () => {
    expect(isTyping(element('input', { type: 'text' }))).toBe(true)
    expect(isTyping(element('input', { type: 'radio' }))).toBe(false)
    expect(isTyping(element('button'))).toBe(false)
    expect(isTyping(null)).toBe(false)
    expect(isTyping(document)).toBe(false)
  })
})

describe('somethingOnTop', () => {
  it('sees an open dialog or a menu, not a closed dialog', () => {
    const dialog = element('dialog')
    expect(somethingOnTop()).toBe(false)
    dialog.setAttribute('open', '')
    expect(somethingOnTop()).toBe(true)
    dialog.remove()
    element('div', { role: 'menu' })
    expect(somethingOnTop()).toBe(true)
  })
})

describe('useShortcuts', () => {
  function keydown(key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  }

  it('runs the shortcut and takes the key only when something was done', () => {
    const run = vi.fn((shortcut: Shortcut) => shortcut === 'help')
    const { unmount } = renderHook(() => useShortcuts(run))

    expect(keydown('?').defaultPrevented).toBe(true)
    expect(run).toHaveBeenLastCalledWith('help')
    // Nothing to go to: the arrow keeps scrolling the page.
    expect(keydown('ArrowDown').defaultPrevented).toBe(false)
    expect(run).toHaveBeenLastCalledWith('next')

    unmount()
    keydown('?')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('does nothing while typing, with a modifier, or with a dialog or a menu on top', () => {
    const run = vi.fn(() => true)
    renderHook(() => useShortcuts(run))

    const field = element('input')
    expect(keydown('n', field).defaultPrevented).toBe(false)
    keydown('e', element('textarea'))
    keydown('Delete', element('div', { contenteditable: 'true' }))
    keydown('e', document.body, { ctrlKey: true })
    keydown('Delete', document.body, { metaKey: true })

    const dialog = element('dialog', { open: '' })
    keydown('e', dialog)
    keydown('?')
    dialog.remove()
    const menu = element('div', { role: 'menu' })
    keydown('ArrowDown', menu)
    menu.remove()
    expect(run).not.toHaveBeenCalled()

    keydown('e')
    expect(run).toHaveBeenCalledWith('edit')
  })

  it('always calls the latest handler', () => {
    const first = vi.fn(() => true)
    const second = vi.fn(() => true)
    const { rerender } = renderHook(({ run }) => useShortcuts(run), {
      initialProps: { run: first },
    })
    rerender({ run: second })
    keydown('/')
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith('add')
  })
})
