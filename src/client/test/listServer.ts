import type { AddItemInput, ClearScope, Item, UpdateItemBody } from '../../shared/item'
import { learnedSections, type Product } from '../../shared/products'
import { classify } from '../../shared/sections/classify'
import {
  applyOp,
  describeAdd,
  type ListOp,
  nameTaken,
  rememberAdded,
  rememberCorrection,
} from '../list/ops'
import { type Handler, jsonResponse } from './fetch'

const body = (init: RequestInit | undefined): unknown => JSON.parse(String(init?.body ?? '{}'))
const lastSegment = (url: string) =>
  decodeURIComponent(new URL(url, 'http://localhost').pathname.split('/').pop() ?? '')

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
    if (JSON.stringify(before) !== JSON.stringify(state.items)) state.revision++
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
      const results = feedback.map((entry) => ({
        outcome: entry.outcome,
        item: state.items.find((candidate) => candidate.id === entry.id),
      }))
      return jsonResponse({ revision: state.revision, results })
    },
    'PATCH /api/items/:id': (init, url) => {
      const id = lastSegment(url)
      // When it was done on the device; an older app does not say it: now.
      const { at = new Date().toISOString(), ...patch } = body(init) as UpdateItemBody
      if (!state.items.some((candidate) => candidate.id === id)) {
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
      return jsonResponse({ revision: state.revision, item })
    },
    'DELETE /api/items/:id': (_init, url) => {
      change({ kind: 'remove', id: lastSegment(url) })
      return jsonResponse({ revision: state.revision })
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
