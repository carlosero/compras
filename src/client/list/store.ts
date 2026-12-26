import { create } from 'zustand'
import {
  type ClearScope,
  type Item,
  type ItemPatch,
  type ListSnapshot,
  MAX_ITEMS_PER_REQUEST,
} from '../../shared/item'
import { learnedSections, type Product } from '../../shared/products'
import type { SectionId } from '../../shared/sections'
import { classify } from '../../shared/sections/classify'
import { cleanName, collapse, itemKey, type ParsedEntry, parseEntry } from '../../shared/text'
import { ApiError, listApi } from '../api'
import { deviceStorage, type KeyValueStorage } from '../storage'
import { showToast } from '../ui/toast'
import {
  type AddFeedback,
  type Aliases,
  addInput,
  answeredIds,
  applyOps,
  applyResponse,
  applyShown,
  currentId,
  describeAdd,
  type ListOp,
  type NewEntry,
  NO_ALIASES,
  nameTaken,
  type OpResponse,
  reapply,
  rememberAdded,
  rememberCorrection,
  updateOp,
  waitingId,
  withIds,
} from './ops'
import { type Queued, readSaved, saveList, saveQueue } from './outbox'

export type ListStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface ListState {
  status: ListStatus
  /** Whose list it is (the account's id), to keep it on this device; null: not kept. */
  account: string | null
  /** The last copy of the list known from the server. */
  base: ListSnapshot
  /** Changes made here and not yet confirmed, in order. */
  queue: Queued[]
  /** What the screen shows: `base` with `queue` applied. */
  items: Item[]
  /** What the ids in `queue` stand for in `items`, when it is not their own item. */
  aliases: Aliases
  /**
   * The ids that items on screen had before, and the ones they have now. An
   * old one is as good as the new one for what follows.
   */
  moved: Aliases
  /** Failed attempts in a row to reach the server; the changes wait meanwhile. */
  failures: number
  /** The server could not be reached the last time (or the browser lost the connection). */
  offline: boolean
  /** The changes waiting were held back (no connection, or from a previous visit). */
  backlog: boolean
  /**
   * What the list learned of the names it has had (from the server, and from
   * the changes made here): the section to show at once when adding.
   */
  products: Product[]

  /**
   * Opens the list of an account: at once with what this device kept of it
   * (also without a network), then catching up with the server.
   */
  open(account: string | null): void
  load(): Promise<void>
  /**
   * Adds what was typed in «Añadir…» (or entries already read, such as a
   * suggestion); says what happened to each entry.
   */
  add(input: string | ParsedEntry[]): AddFeedback[]
  /** Marks as bought, or back to pending; returns the item as it is now. */
  toggle(id: string): Item | null
  update(id: string, patch: ItemPatch): 'ok' | 'name_taken' | 'not_found'
  /** Returns the removed item, for «Deshacer». */
  remove(id: string): Item | null
  /** Brings back removed items as they were («Deshacer»). */
  restore(items: Item[]): void
  /** Returns what was removed, for «Deshacer». */
  clear(scope: ClearScope): Item[]
  /** Sends what is waiting now, then catches up (the connection or the app is back, «Reintentar»). */
  retry(): void
  /** The browser says the connection is gone. */
  connectionLost(): void
  /** The browser says the connection is back: what waits goes now. */
  connectionBack(): void
  /** The session is back after it ended: carry on. */
  resume(): void
  /** Another account, or none: forget everything in memory (what the device keeps stays). */
  reset(): void
}

export interface ListDeps {
  api: typeof listApi
  now: () => number
  newId: () => string
  notify: (text: string) => void
  /** Where each account's list is kept between visits. */
  storage: KeyValueStorage | null
  /** Whether the browser says there is a network (`navigator.onLine`). */
  online: () => boolean
}

const EMPTY: ListSnapshot = { revision: 0, items: [] }

/**
 * Waits between attempts while the server cannot be reached, growing up to a
 * minute. Coming back to the app, the connection coming back, a new change
 * and, with the app in view, every refresh (see sync.ts) try again at once.
 */
export const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 20_000, 40_000, 60_000] as const
/** A change the server keeps failing on (500) is given up after this many tries. */
const SERVER_ERROR_TRIES = 3
/**
 * The same for answers that are not from the app: this many and for this long,
 * since a new version can be starting. Not only a count, which quick taps
 * would use up, nor only a time, which goes by with the phone put away.
 */
const FOREIGN_TRIES = 10
const FOREIGN_MS = 10 * 60_000

/**
 * The server cannot be reached: no network, or it is down for a moment (the
 * proxy in front of it answers, as while a new version starts).
 */
function unreachable(status: number): boolean {
  return (
    status === 0 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (status >= 520 && status <= 530)
  )
}

/** The server asks to wait a moment (too many requests, or it took too long). */
function busy(status: number): boolean {
  return status === 408 || status === 429
}

/**
 * A 4xx without the reason the app always gives: the proxy answered for it (as
 * while a new version starts), or the answer came cut. It refuses nothing.
 */
function foreign(error: ApiError): boolean {
  return error.status >= 400 && error.status < 500 && error.code === 'server_error'
}

const initial = {
  status: 'idle' as ListStatus,
  account: null as string | null,
  base: EMPTY,
  queue: [] as Queued[],
  items: [] as Item[],
  aliases: NO_ALIASES,
  moved: NO_ALIASES,
  failures: 0,
  offline: false,
  backlog: false,
  products: [] as Product[],
}

export function createListStore(deps: Partial<ListDeps> = {}) {
  const api = deps.api ?? listApi
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const notify = deps.notify ?? ((text: string) => showToast(text))
  const storage = deps.storage === undefined ? deviceStorage() : deps.storage
  const online =
    deps.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false)

  let seq = 0
  let sending = false
  // While the list is being loaded nothing is sent: an answer to a change
  // could otherwise arrive before an older copy of the list.
  let loading = false
  let paused = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let serverErrors = 0
  /** Answers in a row that were not from the app, and when the first one came. */
  let strangers = { count: 0, since: 0 }
  // Goes up on reset: answers that arrive for a previous session are ignored.
  let generation = 0
  // The learned sections by key, made again only when the products change.
  let learned: { products: Product[]; sections: Map<string, SectionId> } | undefined

  const store = create<ListState>()((set, get) => {
    const at = (offsetMs = 0) => new Date(now() + offsetMs).toISOString()
    const ops = (queue: Queued[]) => queue.map((queued) => queued.op)

    /** Another copy of the list and what still waits: what the screen shows with them. */
    function shown(state: ListState, base: ListSnapshot, queue = state.queue, renamed?: Aliases) {
      const before = { ...state, ops: ops(state.queue) }
      return { base, queue, ...reapply(before, base.items, ops(queue), renamed) }
    }

    /** What waits without a change that is over, for the ids it left. */
    function without(done: Queued, queue: Queued[], renamed: Aliases): Queued[] {
      return queue
        .filter((queued) => queued.seq !== done.seq)
        .map((queued) => ({ ...queued, op: withIds(queued.op, renamed) }))
    }

    /**
     * The server answered: whatever it was, there is a connection. Unless the
     * browser has said since that it is gone: an answer that was already on
     * its way does not hide «Sin conexión» (its «online» event clears it).
     */
    function reached() {
      if (get().offline && online()) set({ offline: false })
    }

    function sectionsLearned(): Map<string, SectionId> {
      const { products } = get()
      if (learned?.products !== products) {
        learned = { products, sections: learnedSections(products) }
      }
      return learned.sections
    }

    /**
     * Fetches again what the list learned, after it changed elsewhere. If a
     * change made here is still on its way, the answer may not have it yet:
     * then what is known here stays until the next time.
     */
    async function refreshProducts() {
      const mine = generation
      try {
        const { products } = await api.products()
        if (mine === generation && get().queue.length === 0) set({ products })
      } catch {
        // Only a help: without it, the server still puts each thing in its section.
      }
    }

    function enqueue(op: ListOp) {
      set((state) => ({
        queue: [...state.queue, { seq: ++seq, op }],
        ...applyShown(state, op),
      }))
      // Someone is using the list: worth trying now, even if a retry was due later.
      sendNow()
    }

    function sendNow() {
      clearTimeout(retryTimer)
      retryTimer = undefined
      void flush()
    }

    /** The item on screen by its id, or by one it had. */
    function find(id: string): Item | undefined {
      const { items, moved } = get()
      const current = currentId(moved, id)
      return items.find((item) => item.id === current)
    }

    /** The id its changes go to the queue with. */
    function idToQueue(id: string): string {
      const state = get()
      return waitingId({ ...state, ops: ops(state.queue) }, id)
    }

    function drop(failed: Queued) {
      set((state) => {
        // What was refused could be in the list already: the rest is for that one.
        const renamed = applyOps(state.base.items, [failed.op]).aliases
        const queue = without(failed, state.queue, renamed)
        return {
          ...shown(state, state.base, queue, renamed),
          backlog: state.backlog && queue.length > 0,
        }
      })
    }

    function send(op: ListOp): Promise<OpResponse> {
      switch (op.kind) {
        case 'add':
          return api.add(op.entries.map(addInput))
        case 'update':
          // With when it was done here and how it was left: without signal it
          // can arrive hours later, with the item gone.
          return api.update(op.id, { ...op.patch, at: op.at, item: op.item })
        case 'remove':
          return api.remove(op.id)
        case 'clear':
          return api.clear(op.scope)
      }
    }

    function scheduleRetry() {
      const failures = get().failures + 1
      const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length) - 1]
      set({ failures })
      clearTimeout(retryTimer)
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void flush()
      }, delay)
    }

    /** After a failure: true to go on with the next change, false to stop for now. */
    function recover(error: unknown, failed: Queued | undefined): boolean {
      if (!(error instanceof ApiError)) {
        console.error('No se pudo enviar un cambio de la lista:', error)
        if (!failed) return false
        drop(failed)
        notify('Algo salió mal al guardar un cambio.')
        return true
      }
      // The session ended: the dialog asks to log in again, then resume() carries on.
      if (error.status === 401) {
        paused = true
        return false
      }
      const away = unreachable(error.status)
      const notTheApp = !busy(error.status) && foreign(error)
      if (notTheApp) {
        const { count, since } = strangers
        strangers = { count: count + 1, since: count === 0 ? now() : since }
      } else if (!away) {
        strangers = { count: 0, since: 0 }
      }
      if (away || notTheApp) set({ offline: true })
      else reached()
      if (away || notTheApp || busy(error.status) || error.status >= 500) {
        // Catching up with the server can wait for the next time.
        if (!failed) return false
        // What always fails would block the rest forever.
        if (!away && !busy(error.status)) {
          const over = notTheApp
            ? strangers.count >= FOREIGN_TRIES && now() - strangers.since >= FOREIGN_MS
            : ++serverErrors >= SERVER_ERROR_TRIES
          if (over) {
            serverErrors = 0
            strangers = { count: 0, since: 0 }
            drop(failed)
            notify('No se pudo guardar un cambio. Vuelve a intentarlo.')
            return true
          }
        }
        set({ backlog: true })
        scheduleRetry()
        return false
      }
      // The server refused the change for good (gone, name taken, list full…):
      // dropping it undoes it on screen.
      if (!failed) return false
      drop(failed)
      if (error.status !== 404) notify(error.message)
      return true
    }

    async function flush(): Promise<void> {
      if (sending || loading || paused || retryTimer !== undefined) return
      if (get().status !== 'ready') return
      sending = true
      const mine = generation
      try {
        while (mine === generation) {
          const next = get().queue[0]
          try {
            if (next) {
              const response = await send(next.op)
              if (mine !== generation) return
              serverErrors = 0
              strangers = { count: 0, since: 0 }
              // All at once, so the device keeps it together: what waits never
              // points to an id the server did not take.
              const renamed = answeredIds(next.op, response)
              set((state) => {
                const base = applyResponse(state.base, next.op, response)
                const queue = without(next, state.queue, renamed)
                return {
                  ...shown(state, base, queue, renamed),
                  failures: 0,
                  offline: !online(),
                  backlog: state.backlog && queue.length > 0,
                }
              })
            } else {
              // Nothing waiting: catch up with changes made elsewhere (Claude, another device).
              const fresh = await api.get(get().base.revision)
              if (mine !== generation) return
              reached()
              if (fresh) {
                set((state) => shown(state, fresh))
                void refreshProducts()
              }
              if (get().queue.length === 0) return
            }
          } catch (error) {
            if (mine !== generation || !recover(error, next)) return
          }
        }
      } finally {
        if (mine === generation) sending = false
      }
    }

    function addChunks(entries: NewEntry[], feedback?: AddFeedback[]) {
      for (let start = 0; start < entries.length; start += MAX_ITEMS_PER_REQUEST) {
        // Each request starts its own milliseconds, so the order of arrival holds.
        const op: ListOp = {
          kind: 'add',
          at: at(start),
          entries: entries.slice(start, start + MAX_ITEMS_PER_REQUEST),
        }
        feedback?.push(...describeAdd(get().items, op))
        enqueue(op)
      }
    }

    return {
      ...initial,

      open(account) {
        if (account === get().account) {
          // Back to the list (from «Ajustes»): catch up.
          const { status } = get()
          if (status === 'idle' || status === 'error') void get().load()
          else get().retry()
          return
        }
        get().reset()
        const saved = account ? readSaved(storage, account) : null
        if (saved) {
          seq = Math.max(seq, ...saved.queue.map((queued) => queued.seq))
          set({
            account,
            status: 'ready',
            base: saved.base,
            products: saved.products,
            queue: saved.queue,
            ...applyOps(saved.base.items, ops(saved.queue)),
            backlog: saved.queue.length > 0,
          })
        } else {
          set({ account })
        }
        void get().load()
      },

      async load() {
        const mine = generation
        // With a copy on screen already (kept on the device), only what changed since comes.
        const known = get().status === 'ready' ? get().base.revision : undefined
        if (get().status !== 'ready') set({ status: 'loading' })
        loading = true
        try {
          const [snapshot, fresh] = await Promise.all([
            api.get(known),
            api.products().catch(() => null),
          ])
          if (mine !== generation) return
          // Changes still waiting go on top of the newer copy: a revision
          // that came meanwhile (Claude, another device) and what was done
          // here, together. On the same item the last change wins, as on the server.
          if (snapshot) set((state) => shown(state, snapshot))
          if (fresh && get().queue.length === 0) set({ products: fresh.products })
          set({ status: 'ready', offline: !online() })
        } catch (error) {
          if (mine !== generation) return
          if (error instanceof ApiError) {
            if (error.status === 401) paused = true
            else if (unreachable(error.status)) set({ offline: true })
          }
          if (get().status !== 'ready') set({ status: 'error' })
        } finally {
          if (mine === generation) loading = false
        }
        // What waits goes now (or starts waiting for its next try).
        if (get().status === 'ready' && get().queue.length > 0) void flush()
      },

      add(input) {
        const sections = sectionsLearned()
        const parsed =
          typeof input === 'string'
            ? parseEntry(input)
            : input
                .map((entry) => ({
                  name: cleanName(entry.name),
                  quantity: collapse(entry.quantity),
                }))
                .filter((entry) => itemKey(entry.name).length > 0)
        const entries = parsed.map((entry) => ({
          id: newId(),
          ...entry,
          guess: classify(entry.name, sections),
        }))
        const feedback: AddFeedback[] = []
        addChunks(entries, feedback)
        const added = feedback.filter((f) => f.outcome === 'added' || f.outcome === 'restored')
        if (added.length > 0) {
          set((state) => ({ products: rememberAdded(state.products, added, at()) }))
        }
        return feedback
      },

      toggle(id) {
        const item = find(id)
        if (!item) return null
        enqueue(updateOp(item, { bought: item.boughtAt === null }, at(), idToQueue(id)))
        return find(id) ?? null
      },

      update(id, patch) {
        const item = find(id)
        if (!item) return 'not_found'
        const clean: ItemPatch = { ...patch }
        if (patch.name !== undefined) clean.name = cleanName(patch.name)
        if (patch.quantity !== undefined) clean.quantity = collapse(patch.quantity)
        if (clean.name !== undefined && nameTaken(get().items, clean.name, item.id)) {
          return 'name_taken'
        }
        enqueue(updateOp(item, clean, at(), idToQueue(id)))
        // Moved by hand: the list learns it at once, as the server will.
        const { section } = clean
        if (section !== undefined && section !== item.section) {
          const name = clean.name ?? item.name
          set((state) => ({
            products: rememberCorrection(state.products, { name, section }, at()),
          }))
        }
        return 'ok'
      },

      remove(id) {
        const item = find(id)
        if (!item) return null
        enqueue({ kind: 'remove', id: idToQueue(id) })
        return item
      },

      restore(items) {
        const { items: onScreen, moved } = get()
        // Over its name added again it stays pending, as on screen: also if
        // that one is gone when this arrives, so marking it then still counts.
        const again = (item: Item) => nameTaken(onScreen, item.name, currentId(moved, item.id))
        addChunks(
          items.map((item) => ({
            id: idToQueue(item.id),
            name: item.name,
            quantity: item.quantity,
            section: item.section,
            boughtAt: again(item) ? null : item.boughtAt,
            createdAt: item.createdAt,
          })),
        )
      },

      clear(scope) {
        const removed = get().items.filter((item) => scope === 'all' || item.boughtAt !== null)
        if (removed.length > 0) enqueue({ kind: 'clear', scope })
        return removed
      },

      retry() {
        if (get().status === 'error') {
          clearTimeout(retryTimer)
          retryTimer = undefined
          void get().load()
        } else {
          sendNow()
        }
      },

      connectionLost() {
        set({ offline: true })
      },

      connectionBack() {
        // «Enviando…» until the server says otherwise.
        set({ offline: false })
        get().retry()
      },

      resume() {
        paused = false
        if (get().status === 'ready') void flush()
        else void get().load()
      },

      reset() {
        generation++
        clearTimeout(retryTimer)
        retryTimer = undefined
        sending = false
        loading = false
        paused = false
        serverErrors = 0
        strangers = { count: 0, since: 0 }
        set(initial)
      },
    }
  })

  // What changes is kept on the device at once (before the next task), so
  // closing the app right after a change does not lose it.
  let unsaved: { list: boolean; queue: boolean } | null = null
  store.subscribe((state, previous) => {
    // Opening another account (or none) brings its own copy: nothing new to keep.
    if (state.account === null || state.account !== previous.account) return
    const list = state.base !== previous.base || state.products !== previous.products
    const queue = state.queue !== previous.queue
    if (!list && !queue) return
    if (!unsaved) {
      unsaved = { list: false, queue: false }
      queueMicrotask(() => {
        const pending = unsaved
        unsaved = null
        const { account, base, products, queue: waiting } = store.getState()
        if (!pending || account === null) return
        if (pending.list) saveList(storage, account, { base, products })
        if (pending.queue) saveQueue(storage, account, waiting)
      })
    }
    unsaved.list ||= list
    unsaved.queue ||= queue
  })
  return store
}

/** The list of the account that is logged in. */
export const useList = createListStore()
