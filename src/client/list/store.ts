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
import { showToast } from '../ui/toast'
import {
  type AddFeedback,
  addInput,
  applyOp,
  applyOps,
  applyResponse,
  describeAdd,
  inStep,
  type ListOp,
  type NewEntry,
  nameTaken,
  type OpResponse,
  rememberAdded,
  rememberCorrection,
} from './ops'

export type ListStatus = 'idle' | 'loading' | 'ready' | 'error'

interface Queued {
  seq: number
  op: ListOp
}

export interface ListState {
  status: ListStatus
  /** The last copy of the list known from the server. */
  base: ListSnapshot
  /** Changes made here and not yet confirmed, in order. */
  queue: Queued[]
  /** What the screen shows: `base` with `queue` applied. */
  items: Item[]
  /** Failed attempts in a row to reach the server; the changes wait meanwhile. */
  failures: number
  /**
   * What the list learned of the names it has had (from the server, and from
   * the changes made here): the section to show at once when adding.
   */
  products: Product[]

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
  /** Sends what is waiting now (the connection is back, or «Reintentar»). */
  retry(): void
  /** The session is back after it ended: carry on. */
  resume(): void
  /** Another account, or none: forget everything. */
  reset(): void
}

export interface ListDeps {
  api: typeof listApi
  now: () => number
  newId: () => string
  notify: (text: string) => void
}

const EMPTY: ListSnapshot = { revision: 0, items: [] }

/** Waits between attempts while the server cannot be reached. */
export const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 20_000, 30_000] as const
/** A change the server keeps failing on (5xx) is given up after this many tries. */
const SERVER_ERROR_TRIES = 3

const initial = {
  status: 'idle' as ListStatus,
  base: EMPTY,
  queue: [],
  items: [],
  failures: 0,
  products: [] as Product[],
}

export function createListStore(deps: Partial<ListDeps> = {}) {
  const api = deps.api ?? listApi
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const notify = deps.notify ?? ((text: string) => showToast(text))

  let seq = 0
  let sending = false
  let paused = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let serverErrors = 0
  // Something else changed the list: the next catch-up fetches it in full.
  let stale = false
  // Goes up on reset: answers that arrive for a previous session are ignored.
  let generation = 0
  // The learned sections by key, made again only when the products change.
  let learned: { products: Product[]; sections: Map<string, SectionId> } | undefined

  return create<ListState>()((set, get) => {
    const at = (offsetMs = 0) => new Date(now() + offsetMs).toISOString()
    const ops = (queue: Queued[]) => queue.map((queued) => queued.op)

    function setBase(base: ListSnapshot) {
      set((state) => ({ base, items: applyOps(base.items, ops(state.queue)) }))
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
        items: applyOp(state.items, op),
      }))
      void flush()
    }

    function drop(failed: Queued) {
      set((state) => {
        const queue = state.queue.filter((queued) => queued.seq !== failed.seq)
        return { queue, items: applyOps(state.base.items, ops(queue)) }
      })
    }

    function send(op: ListOp): Promise<OpResponse> {
      switch (op.kind) {
        case 'add':
          return api.add(op.entries.map(addInput))
        case 'update':
          return api.update(op.id, op.patch)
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
      const temporary = error.status === 0 || error.status === 429 || error.status >= 500
      if (temporary) {
        // Catching up with the server can wait for the next change.
        if (!failed) return false
        if (error.status !== 0 && ++serverErrors >= SERVER_ERROR_TRIES) {
          serverErrors = 0
          drop(failed)
          notify('No se pudo guardar un cambio. Vuelve a intentarlo.')
          return true
        }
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
      if (sending || paused || retryTimer !== undefined || get().status !== 'ready') return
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
              if (!inStep(get().base, next.op, response)) stale = true
              set((state) => {
                const base = applyResponse(state.base, next.op, response)
                const queue = state.queue.filter((queued) => queued.seq !== next.seq)
                return { base, queue, items: applyOps(base.items, ops(queue)), failures: 0 }
              })
            } else {
              // Nothing waiting: catch up with changes made elsewhere (Claude, another device).
              const fresh = await api.get(stale ? undefined : get().base.revision)
              if (mine !== generation) return
              stale = false
              if (fresh) {
                setBase(fresh)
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

      async load() {
        const mine = generation
        if (get().status !== 'ready') set({ status: 'loading' })
        try {
          const [snapshot, known] = await Promise.all([api.get(), api.products().catch(() => null)])
          if (mine !== generation) return
          if (snapshot) setBase(snapshot)
          if (known && get().queue.length === 0) set({ products: known.products })
          stale = false
          set({ status: 'ready' })
          if (get().queue.length > 0) void flush()
        } catch (error) {
          if (mine !== generation) return
          if (error instanceof ApiError && error.status === 401) paused = true
          if (get().status !== 'ready') set({ status: 'error' })
        }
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
        const item = get().items.find((candidate) => candidate.id === id)
        if (!item) return null
        enqueue({ kind: 'update', at: at(), id, patch: { bought: item.boughtAt === null } })
        return get().items.find((candidate) => candidate.id === id) ?? null
      },

      update(id, patch) {
        const item = get().items.find((candidate) => candidate.id === id)
        if (!item) return 'not_found'
        const clean: ItemPatch = { ...patch }
        if (patch.name !== undefined) clean.name = cleanName(patch.name)
        if (patch.quantity !== undefined) clean.quantity = collapse(patch.quantity)
        if (clean.name !== undefined && nameTaken(get().items, clean.name, id)) return 'name_taken'
        enqueue({ kind: 'update', at: at(), id, patch: clean })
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
        const item = get().items.find((candidate) => candidate.id === id)
        if (!item) return null
        enqueue({ kind: 'remove', id })
        return item
      },

      restore(items) {
        addChunks(
          items.map((item) => ({
            id: item.id,
            name: item.name,
            quantity: item.quantity,
            section: item.section,
            boughtAt: item.boughtAt,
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
        clearTimeout(retryTimer)
        retryTimer = undefined
        if (get().status === 'error') void get().load()
        else void flush()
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
        paused = false
        serverErrors = 0
        stale = false
        set(initial)
      },
    }
  })
}

/** The list of the account that is logged in. */
export const useList = createListStore()
