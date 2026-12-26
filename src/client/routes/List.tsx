import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useLocation } from 'wouter'
import type { Item, ItemPatch } from '../../shared/item'
import { sectionLabel } from '../../shared/sections'
import type { ParsedEntry } from '../../shared/text'
import { AddForm } from '../list/AddForm'
import { ItemRow, sectionColor } from '../list/ItemRow'
import { ItemSheet, type SaveResult } from '../list/ItemSheet'
import styles from '../list/List.module.css'
import { type AddFeedback, currentId, groupList } from '../list/ops'
import { ShortcutsHelp } from '../list/ShortcutsHelp'
import { type Shortcut, useShortcuts } from '../list/shortcuts'
import { useList } from '../list/store'
import { keepInSync } from '../list/sync'
import { usePwa } from '../pwa/state'
import { useSession } from '../session'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { ChevronIcon, MoreIcon } from '../ui/icons'
import { Menu } from '../ui/Menu'
import { showToast, type ToastAction } from '../ui/toast'
import { useDocumentTitle } from '../useDocumentTitle'

/** How long a row stays highlighted after adding or moving it. */
const FLASH_MS = 1_300

/** What a screen reader hears after «Deshacer». */
export function restoredMessage(items: readonly Pick<Item, 'name'>[]): string {
  const [first] = items
  if (!first) return ''
  return items.length === 1
    ? `${first.name} vuelve a la lista`
    : `${items.length} vuelven a la lista`
}

/** Whether a mouse or a trackpad is at hand: then the menu offers the shortcuts. */
function finePointer(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(any-pointer: fine)').matches
}

/** What to tell after adding: quietly when all is new, in a toast when something was there. */
function addMessage(feedback: AddFeedback[]): { text: string; visible: boolean } {
  const added = feedback.filter((entry) => entry.outcome === 'added')
  const known = feedback.filter((entry) => entry.outcome !== 'added')
  const [firstAdded] = added
  const [firstKnown] = known
  const addedText = firstAdded
    ? added.length === 1
      ? `Añadido a ${sectionLabel(firstAdded.section)}: ${firstAdded.name}`
      : `${added.length} añadidos`
    : ''
  const knownText = firstKnown
    ? known.length > 1
      ? `${known.length} ya estaban en la lista`
      : firstKnown.outcome === 'restored'
        ? `${firstKnown.name} vuelve a la lista`
        : `${firstKnown.name} ya estaba en la lista`
    : ''
  return { text: [addedText, knownText].filter(Boolean).join(' · '), visible: known.length > 0 }
}

/** The list screen: add, mark in the store, edit, remove and clear. */
export function List() {
  useDocumentTitle(null)
  const [, navigate] = useLocation()
  const logout = useSession((state) => state.logout)
  const account = useSession((state) => state.user?.id ?? null)
  const status = useList((state) => state.status)
  const items = useList((state) => state.items)
  const moved = useList((state) => state.moved)
  const products = useList((state) => state.products)
  const waiting = useList((state) => state.queue.length)
  const offline = useList((state) => state.offline)
  const backlog = useList((state) => state.backlog)
  const updateReady = usePwa((state) => state.updateReady)
  const view = useMemo(() => groupList(items), [items])

  const [editingId, setEditingId] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [boughtOpen, setBoughtOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [flashIds, setFlashIds] = useState<ReadonlySet<string>>(new Set())
  const [announcement, setAnnouncement] = useState('')

  const listRef = useRef<HTMLDivElement>(null)
  const addRef = useRef<HTMLInputElement>(null)
  const boughtToggleRef = useRef<HTMLButtonElement>(null)
  // The row to focus after the next render (its checkbox, or its «⋯»): the one
  // that was toggled or removed leaves its place, and the keyboard must not
  // lose its spot.
  const focusAfter = useRef<{ id: string; more?: boolean; preventScroll?: boolean } | null>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const announcements = useRef(0)
  const boughtId = useId()

  // The ids kept here can be of items that have another one now (see `moved`).
  const editingNow = editingId && currentId(moved, editingId)
  const editing = editingNow ? (items.find((item) => item.id === editingNow) ?? null) : null
  const flashing = useMemo(
    () => new Set([...flashIds].map((id) => currentId(moved, id))),
    [flashIds, moved],
  )

  // The list of the account: at once from this device, then kept in step with the server.
  useEffect(() => {
    useList.getState().open(account)
    return keepInSync()
  }, [account])

  useEffect(() => () => clearTimeout(flashTimer.current), [])

  // The item went away while its sheet was open (removed elsewhere).
  useEffect(() => {
    if (editingId && !editing) setEditingId(null)
  }, [editingId, editing])

  // An item changes its id with the focus on its row: that row is another
  // element after the next render, and the focus stays on it.
  useEffect(() => {
    return useList.subscribe((state) => {
      const focused = document.activeElement
      const id = focused?.closest<HTMLElement>('[data-item-id]')?.dataset.itemId
      if (!id || !state.moved.has(id)) return
      const more = !focused?.matches('[role="checkbox"]')
      focusAfter.current = { id, more, preventScroll: true }
    })
  }, [])

  // After the dialogs have given the focus back (their effects run first).
  useEffect(() => {
    const target = focusAfter.current
    if (!target) return
    focusAfter.current = null
    const id = currentId(moved, target.id)
    const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-item-id]') ?? []
    const row = [...rows].find((element) => element.dataset.itemId === id)
    const button = row?.querySelector<HTMLElement>(
      target.more ? 'button:not([role])' : '[role="checkbox"]',
    )
    ;(button ?? boughtToggleRef.current)?.focus({ preventScroll: target.preventScroll })
  })

  const announce = useCallback((text: string) => {
    // A different text each time, so the same message is read again.
    announcements.current += 1
    setAnnouncement(announcements.current % 2 ? text : `${text} `)
  }, [])

  const flash = useCallback((ids: string[]) => {
    setFlashIds(new Set(ids))
    clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlashIds(new Set()), FLASH_MS)
  }, [])

  /** The rows on screen, in order. */
  const rowsOnScreen = useCallback(
    () => [...(listRef.current?.querySelectorAll<HTMLElement>('[data-item-id]') ?? [])],
    [],
  )

  /** The row after this one on screen, or the one before. */
  const neighborOf = useCallback(
    (id: string): string | null => {
      const ids = rowsOnScreen().map((row) => row.dataset.itemId ?? '')
      const index = ids.indexOf(id)
      if (index < 0) return null
      return ids[index + 1] ?? ids[index - 1] ?? null
    },
    [rowsOnScreen],
  )

  /** «Deshacer»: brings back what was just removed, as it was and where it was. */
  const undo = useCallback(
    (removed: Item[]): ToastAction => ({
      label: 'Deshacer',
      onAction: () => {
        // The toast and its button go away: the focus goes to what came back.
        focusAfter.current = removed[0] ? { id: removed[0].id } : null
        useList.getState().restore(removed)
        announce(restoredMessage(removed))
      },
    }),
    [announce],
  )

  const handleAdd = useCallback(
    (input: string | ParsedEntry[]) => {
      const feedback = useList.getState().add(input)
      if (feedback.length === 0) return
      flash(feedback.map((entry) => entry.id))
      const message = addMessage(feedback)
      if (message.visible) showToast(message.text)
      else announce(message.text)
    },
    [announce, flash],
  )

  const handleToggle = useCallback(
    (item: Item, viaKeyboard: boolean) => {
      if (viaKeyboard) focusAfter.current = { id: neighborOf(item.id) ?? item.id }
      const now = useList.getState().toggle(item.id)
      if (now) announce(`${now.name}: ${now.boughtAt ? 'comprado' : 'pendiente'}`)
    },
    [announce, neighborOf],
  )

  const handleEdit = useCallback((item: Item) => setEditingId(item.id), [])

  const handleSave = useCallback(
    (item: Item, patch: ItemPatch): SaveResult => {
      const result = useList.getState().update(item.id, patch)
      if (result === 'ok' && patch.section && patch.section !== item.section) {
        flash([item.id])
        announce(`Ahora en ${sectionLabel(patch.section)}: ${patch.name ?? item.name}`)
      }
      return result
    },
    [announce, flash],
  )

  const handleDelete = useCallback(
    (item: Item) => {
      const neighbor = neighborOf(item.id)
      focusAfter.current = neighbor ? { id: neighbor } : null
      setEditingId(null)
      const removed = useList.getState().remove(item.id)
      if (removed) showToast('Borrado', undo([removed]))
    },
    [neighborOf, undo],
  )

  function closeSheet() {
    // The «⋯» that opened it went away with the id its item had: to the one of its row now.
    if (editing && editing.id !== editingId) {
      focusAfter.current = { id: editing.id, more: true, preventScroll: true }
    }
    setEditingId(null)
  }

  // The keyboard on a computer: see list/shortcuts.ts and «Atajos de teclado».
  useShortcuts((shortcut: Shortcut): boolean => {
    if (shortcut === 'help') {
      setHelpOpen(true)
      return true
    }
    if (shortcut === 'add') {
      if (!addRef.current) return false
      addRef.current.focus()
      return true
    }
    const onScreen = rowsOnScreen()
    const focused = document.activeElement
    const current = onScreen.find((row) => row.contains(focused))
    if (shortcut === 'next' || shortcut === 'previous') {
      const index = current ? onScreen.indexOf(current) : -1
      // From nowhere (the page itself), the arrows go to the first or the last row.
      if (!current && focused && focused !== document.body) return false
      const next =
        index < 0
          ? shortcut === 'next'
            ? onScreen[0]
            : onScreen.at(-1)
          : onScreen[shortcut === 'next' ? index + 1 : index - 1]
      if (!next) return Boolean(current)
      next.querySelector<HTMLElement>('[role="checkbox"]')?.focus()
      return true
    }
    const item = current ? items.find((other) => other.id === current.dataset.itemId) : undefined
    if (!item) return false
    if (shortcut === 'edit') handleEdit(item)
    else handleDelete(item)
    return true
  })

  function clearBought() {
    const removed = useList.getState().clear('bought')
    if (removed.length === 0) return
    showToast(removed.length === 1 ? '1 quitado' : `${removed.length} quitados`, undo(removed))
  }

  function emptyList() {
    setConfirming(false)
    const removed = useList.getState().clear('all')
    if (removed.length > 0) showToast('Lista vaciada', undo(removed))
  }

  const ready = status === 'ready'
  const pending = `${waiting} ${waiting === 1 ? 'cambio' : 'cambios'} por enviar`
  const notice = offline
    ? waiting > 0
      ? `Sin conexión · ${pending}`
      : 'Sin conexión'
    : backlog && waiting > 0
      ? 'Enviando…'
      : null

  return (
    <main className={styles.page}>
      <header className={styles.appbar}>
        <h1 className={styles.title}>Compras</h1>
        {ready ? (
          <span className={styles.count}>
            {view.pendingCount > 0 ? `${view.pendingCount} por comprar` : 'Nada por comprar'}
          </span>
        ) : null}
        <Menu
          label="Menú"
          icon={<MoreIcon />}
          items={[
            {
              label: 'Vaciar la lista',
              danger: true,
              disabled: items.length === 0,
              onSelect: () => setConfirming(true),
            },
            ...(finePointer()
              ? [{ label: 'Atajos de teclado', onSelect: () => setHelpOpen(true) }]
              : []),
            { label: 'Historial', onSelect: () => navigate('/historial') },
            { label: 'Ajustes', onSelect: () => navigate('/ajustes') },
            { label: 'Salir', onSelect: () => void logout() },
          ]}
        />
      </header>

      <div role="status">
        {notice ? (
          <p className={styles.notice}>
            <span className={styles.noticeDot} aria-hidden="true" />
            {notice}
          </p>
        ) : null}
        {updateReady ? (
          <p className={styles.notice}>
            <span className={`${styles.noticeDot} ${styles.noticeNew}`} aria-hidden="true" />
            Nueva versión
            <button
              type="button"
              className={styles.noticeAction}
              onClick={() => void usePwa.getState().applyUpdate()}
            >
              Actualizar
            </button>
          </p>
        ) : null}
      </div>

      {ready ? (
        <AddForm onAdd={handleAdd} products={products} items={items} inputRef={addRef} />
      ) : null}

      <div ref={listRef}>
        {status === 'error' ? (
          <div className={styles.state}>
            <p role="alert">No se pudo cargar la lista.</p>
            <Button variant="primary" onClick={() => useList.getState().retry()}>
              Reintentar
            </Button>
          </div>
        ) : !ready ? (
          <div className={styles.state} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            <span className="sr-only">Cargando la lista…</span>
          </div>
        ) : items.length === 0 ? (
          <EmptyList />
        ) : (
          <>
            {view.sections.map(({ section, items: rows }) => (
              <section key={section.id} className={styles.section} style={sectionColor(section.id)}>
                <h2 className={styles.sectionTitle}>
                  <span className={styles.dot} aria-hidden="true" />
                  {section.label} <span className={styles.sectionCount}>· {rows.length}</span>
                </h2>
                <ul className={styles.card}>
                  {rows.map((item) => (
                    <ItemRow
                      key={item.id}
                      item={item}
                      flash={flashing.has(item.id)}
                      onToggle={handleToggle}
                      onEdit={handleEdit}
                    />
                  ))}
                </ul>
              </section>
            ))}
            {view.pendingCount === 0 && view.bought.length > 0 ? (
              <p className={styles.allDone}>No te falta nada.</p>
            ) : null}
            {view.bought.length > 0 ? (
              <section>
                <div className={styles.boughtHead}>
                  <h2>
                    <button
                      ref={boughtToggleRef}
                      type="button"
                      className={styles.boughtToggle}
                      aria-expanded={boughtOpen}
                      aria-controls={boughtOpen ? boughtId : undefined}
                      onClick={() => setBoughtOpen((open) => !open)}
                    >
                      <ChevronIcon open={boughtOpen} />
                      Comprado · {view.bought.length}
                    </button>
                  </h2>
                  <button type="button" className={styles.clearBought} onClick={clearBought}>
                    Quitar comprados
                  </button>
                </div>
                {boughtOpen ? (
                  <ul id={boughtId} className={styles.card}>
                    {view.bought.map((item) => (
                      <ItemRow
                        key={item.id}
                        item={item}
                        flash={flashing.has(item.id)}
                        onToggle={handleToggle}
                        onEdit={handleEdit}
                      />
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : null}
          </>
        )}
      </div>

      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>

      <ItemSheet item={editing} onClose={closeSheet} onSave={handleSave} onDelete={handleDelete} />

      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />

      <Dialog
        open={confirming}
        role="alertdialog"
        title="¿Vaciar la lista?"
        description={
          items.length === 1
            ? 'Se borra el único artículo de la lista.'
            : `Se borran los ${items.length} artículos, pendientes y comprados.`
        }
        onClose={() => setConfirming(false)}
        footer={
          <>
            <Button onClick={() => setConfirming(false)}>Cancelar</Button>
            <Button variant="danger" onClick={emptyList}>
              Vaciar
            </Button>
          </>
        }
      />
    </main>
  )
}

function EmptyList() {
  return (
    <div className={styles.empty}>
      <svg viewBox="0 0 64 64" width="72" height="72" aria-hidden="true">
        <path
          d="M19 25h26l-2.2 21.2A4 4 0 0 1 38.8 50H25.2a4 4 0 0 1-4-3.8z"
          fill="var(--surface)"
          stroke="var(--ink-3)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M25.5 25v-3.2a6.5 6.5 0 0 1 13 0V25"
          fill="none"
          stroke="var(--ink-3)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
      <h2 className={styles.emptyTitle}>Tu lista está vacía</h2>
      <p>Escribe arriba lo que haga falta; varios a la vez, separados por comas.</p>
      <p>
        O pídeselo a Claude: <q>añade leche, huevos y café</q>.
      </p>
    </div>
  )
}
