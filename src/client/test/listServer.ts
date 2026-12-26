import type { AddItemInput, AddResult, ClearScope, Item, UpdateItemBody } from '../../shared/item'
import { learnedSections, type Product } from '../../shared/products'
import { classify } from '../../shared/sections/classify'
import {
  applyOp,
  applyOps,
  currentId,
  describeAdd,
  type ListOp,
  nameTaken,
  rememberAdded,
  rememberCorrection,
} from '../list/ops'
import { type Handler, jsonResponse } from './fetch'

const body = (init: RequestInit | undefined): unknown => JSON.parse(String(init?.body ?? '{}'))
const differ = (a: Item[], b: Item[]) => JSON.stringify(a) !== JSON.stringify(b)
const lastSegment = (url: string) =>
  decodeURIComponent(new URL(url, 'http://localhost').pathname.split('/').pop() ?? '')

/** What adding does to a list, as the server answers: one result for each entry, in order. */
export function addResults(items: Item[], op: Extract<ListOp, { kind: 'add' }>): AddResult[] {
  let before = items
  return op.entries.map((entry) => {
    const one = { ...op, entries: [entry] }
    const after = applyOps(before, [one])
    const id = currentId(after.aliases, entry.id)
    const item = after.items.find((candidate) => candidate.id === id) as Item
    // An id that was there is a retry: it says nothing new.
    const retry = before.some((known) => known.id === entry.id)
    const outcome = retry ? undefined : describeAdd(before, one)[0]?.outcome
    before = after.items
    return { item, outcome: outcome ?? 'unchanged' }
  })
}

/**
 * A list server in memory with the same rules as the real one (sections and
 * what the list learns included), as routes for mockApi.
 */
export function fakeListServer(items: Item[] = [], products: Product[] = []) {
  const state = { revision: 0, items, products }
  let ids = 0

  /** Applies a change; returns the items as they were before it. */
  function change(op: ListOp): Item[] {
    const before = state.items
    state.items = applyOp(before, op)
    if (differ(before, state.items)) state.revision++
    return before
  }

  const routes: Record<string, Handler> = {
    'GET /api/list': () =>
      jsonResponse({ revision: state.revision, items: state.items }, 200, {
        etag: `"${state.revision}"`,
      }),
    'POST /api/items': (init) => {
      const { items: entries } = body(init) as { items: AddItemInput[] }
      const learned = learnedSections(state.products)
      const op = {
        kind: 'add' as const,
        at: new Date().toISOString(),
        entries: entries.map((entry) => ({
          ...entry,
          id: entry.id ?? `server-${++ids}`,
          section: entry.section ?? classify(entry.name, learned),
        })),
      }
      const before = change(op)
      const feedback = describeAdd(before, op)
      const taught = feedback.filter(
        (f) =>
          (f.outcome === 'added' || f.outcome === 'restored') &&
          !entries.some((entry) => entry.id === f.id && entry.createdAt),
      )
      state.products = rememberAdded(state.products, taught, op.at)
      return jsonResponse({ revision: state.revision, results: addResults(before, op) })
    },
    'PATCH /api/items/:id': (init, url) => {
      const id = lastSegment(url)
      // When it was done on the device; an older app does not say it: now.
      const { at = new Date().toISOString(), item: seen, ...patch } = body(init) as UpdateItemBody
      if (!state.items.some((candidate) => candidate.id === id)) {
        // What was bought goes to the history (not here), without coming back to the list.
        if (seen) return jsonResponse({ revision: state.revision, item: null, changed: false })
        return jsonResponse(
          { error: 'Ese artículo ya no está en la lista.', code: 'not_found' },
          404,
        )
      }
      if (patch.name !== undefined && nameTaken(state.items, patch.name, id)) {
        return jsonResponse(
          { error: `Ya hay «${patch.name}» en la lista.`, code: 'name_taken' },
          409,
        )
      }
      const before = change({ kind: 'update', at, id, patch })
      const item = state.items.find((candidate) => candidate.id === id) as Item
      if (item.section !== before.find((candidate) => candidate.id === id)?.section) {
        state.products = rememberCorrection(state.products, item, at)
      }
      return jsonResponse({ revision: state.revision, item, changed: differ(before, state.items) })
    },
    'DELETE /api/items/:id': (_init, url) => {
      const before = change({ kind: 'remove', id: lastSegment(url) })
      const changed = before.length !== state.items.length
      return jsonResponse({ revision: state.revision, changed })
    },
    'GET /api/products': () => jsonResponse({ products: state.products }),
    'POST /api/list/clear': (init) => {
      const { scope } = body(init) as { scope: ClearScope }
      const before = change({ kind: 'clear', scope })
      return jsonResponse({ revision: state.revision, removed: before.length - state.items.length })
    },
  }
  return { state, routes }
}
