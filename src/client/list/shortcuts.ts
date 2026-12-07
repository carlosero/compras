import { useEffect, useRef } from 'react'

/**
 * The list's single-key shortcuts. Space needs none: the arrows land on a
 * row's checkbox, and Space marks it like any button.
 */
export type Shortcut = 'add' | 'next' | 'previous' | 'edit' | 'delete' | 'help'

const KEYS: Readonly<Record<string, Shortcut>> = {
  '/': 'add',
  n: 'add',
  N: 'add',
  ArrowDown: 'next',
  ArrowUp: 'previous',
  e: 'edit',
  E: 'edit',
  Delete: 'delete',
  // Mac keyboards have no Supr key: ⌫ does the same outside a field.
  Backspace: 'delete',
  '?': 'help',
}

/** Held down, only the arrows repeat: one press marks or deletes one thing. */
const REPEATS: ReadonlySet<Shortcut> = new Set(['next', 'previous'])

/** Input types that take no typing: a single key there is not text. */
const NOT_TEXT = new Set(['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'color'])

/** True when a key press goes to a text field or a contenteditable. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLElement && target.isContentEditable) return true
  if (target.closest('[contenteditable]:not([contenteditable="false"])')) return true
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  return target instanceof HTMLInputElement && !NOT_TEXT.has(target.type)
}

/** True while something sits on top of the list: a dialog, a sheet or a menu. */
export function somethingOnTop(doc: Document = document): boolean {
  return doc.querySelector('dialog[open], [role="menu"]') !== null
}

/** What a key press asks for, or null when it is not a shortcut here and now. */
export function shortcutFor(
  event: Pick<
    KeyboardEvent,
    'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'repeat' | 'isComposing' | 'defaultPrevented'
  > & { target: EventTarget | null },
): Shortcut | null {
  // Shift is allowed: «?», and «/» on many layouts, need it.
  if (event.altKey || event.ctrlKey || event.metaKey) return null
  if (event.defaultPrevented || event.isComposing) return null
  const shortcut = KEYS[event.key]
  if (!shortcut) return null
  if (event.repeat && !REPEATS.has(shortcut)) return null
  if (isTyping(event.target)) return null
  return shortcut
}

/**
 * Listens to the keyboard on the whole page while the list is shown. `run`
 * says whether it did something; only then the key loses its usual effect
 * (the arrows still scroll the page when there is no row to go to).
 */
export function useShortcuts(run: (shortcut: Shortcut) => boolean): void {
  const latest = useRef(run)
  latest.current = run
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const shortcut = shortcutFor(event)
      if (!shortcut || somethingOnTop(document)) return
      if (latest.current(shortcut)) event.preventDefault()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])
}
