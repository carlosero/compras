// The changes the list screen makes, as data: applied at once to what the
// screen shows (optimistic) and sent to the server in order. Pure, so the
// same change can be applied again over a newer copy of the list.

import {
  type AddItemInput,
  type AddItemsResponse,
  type AddOutcome,
  type ClearListResponse,
  type ClearScope,
  compareByArrival,
  type Item,
  type ItemPatch,
  type ListSnapshot,
  planAdd,
  type RemoveItemResponse,
  type UpdateItemResponse,
} from '../../shared/item'
import type { Product } from '../../shared/products'
import { DEFAULT_SECTION, SECTIONS, type Section, type SectionId } from '../../shared/sections'
import { itemKey } from '../../shared/text'

/** An entry to add, already clean, always with its id. */
export type NewEntry = Omit<AddItemInput, 'id'> & {
  id: string
  /**
   * The section the list expects for it, to show it there at once. Only for
   * the screen: the server decides, so it is not sent (see addInput).
   */
  guess?: SectionId
}

export type ListOp =
  | { kind: 'add'; at: string; entries: NewEntry[] }
  | { kind: 'update'; at: string; id: string; patch: ItemPatch }
  | { kind: 'remove'; id: string }
  | { kind: 'clear'; scope: ClearScope }

export type OpResponse =
  | AddItemsResponse
  | UpdateItemResponse
  | RemoveItemResponse
  | ClearListResponse

function sorted(items: Item[]): Item[] {
  return [...items].sort(compareByArrival)
}

/** The same rules as the server: a name is never repeated, a known id is a retry. */
function applyAdd(items: Item[], op: Extract<ListOp, { kind: 'add' }>): Item[] {
  const next = [...items]
  // Like the server: a new item always comes after the last one.
  const last = items.reduce((max, item) => Math.max(max, Date.parse(item.createdAt)), 0)
  let nextArrival = Math.max(Date.parse(op.at), last + 1)
  for (const entry of op.entries) {
    if (next.some((item) => item.id === entry.id)) continue
    const key = itemKey(entry.name)
    const index = next.findIndex((item) => itemKey(item.name) === key)
    const existing = next[index]
    if (existing) {
      const plan = planAdd(existing, entry.quantity ?? '')
      if (plan.outcome !== 'unchanged') {
        next[index] = { ...existing, quantity: plan.quantity, boughtAt: null, updatedAt: op.at }
      }
      continue
    }
    next.push({
      id: entry.id,
      name: entry.name,
      quantity: entry.quantity ?? '',
      section: entry.section ?? entry.guess ?? DEFAULT_SECTION,
      boughtAt: entry.boughtAt ?? null,
      createdAt: entry.createdAt ?? new Date(nextArrival++).toISOString(),
      updatedAt: op.at,
    })
  }
  return sorted(next)
}

function applyUpdate(items: Item[], op: Extract<ListOp, { kind: 'update' }>): Item[] {
  const current = items.find((item) => item.id === op.id)
  if (!current) return items
  const { name, quantity, section, bought } = op.patch
  if (name !== undefined && nameTaken(items, name, op.id)) return items
  const boughtAt =
    bought === undefined ? current.boughtAt : bought ? (current.boughtAt ?? op.at) : null
  const changed: Item = {
    ...current,
    name: name ?? current.name,
    quantity: quantity ?? current.quantity,
    section: section ?? current.section,
    boughtAt,
    updatedAt: op.at,
  }
  return items.map((item) => (item.id === op.id ? changed : item))
}

/** What is sent to the server to add an entry. */
export function addInput({ guess: _guess, ...entry }: NewEntry): AddItemInput {
  return entry
}

/** Applies one change to the items, as the server will. */
export function applyOp(items: Item[], op: ListOp): Item[] {
  switch (op.kind) {
    case 'add':
      return applyAdd(items, op)
    case 'update':
      return applyUpdate(items, op)
    case 'remove':
      return items.filter((item) => item.id !== op.id)
    case 'clear':
      return op.scope === 'all' ? [] : items.filter((item) => item.boughtAt === null)
  }
}

export function applyOps(items: Item[], ops: readonly ListOp[]): Item[] {
  return ops.reduce(applyOp, items)
}

/** The server's answer to a change, folded into the last copy known from it. */
export function applyResponse(base: ListSnapshot, op: ListOp, response: OpResponse): ListSnapshot {
  let items = base.items
  const upsert = (item: Item) => {
    items = [...items.filter((other) => other.id !== item.id), item]
  }
  switch (op.kind) {
    case 'add':
      for (const result of (response as AddItemsResponse).results) upsert(result.item)
      break
    case 'update':
      upsert((response as UpdateItemResponse).item)
      break
    case 'remove':
      items = items.filter((item) => item.id !== op.id)
      break
    case 'clear':
      items = op.scope === 'all' ? [] : items.filter((item) => item.boughtAt === null)
      break
  }
  return { revision: response.revision, items: sorted(items) }
}

/**
 * Whether the server's revision after a change is the one expected from that
 * change alone. If not, something else changed the list meanwhile (Claude,
 * another device) and the copy must be fetched again in full.
 */
export function inStep(base: ListSnapshot, op: ListOp, response: OpResponse): boolean {
  let changed: boolean
  switch (op.kind) {
    case 'add':
      changed = (response as AddItemsResponse).results.some((r) => r.outcome !== 'unchanged')
      break
    case 'update': {
      const before = base.items.find((item) => item.id === op.id)
      const after = (response as UpdateItemResponse).item
      changed = !before || JSON.stringify(before) !== JSON.stringify(after)
      break
    }
    case 'remove':
      changed = base.items.some((item) => item.id === op.id)
      break
    case 'clear':
      changed = (response as ClearListResponse).removed > 0
      break
  }
  return response.revision === base.revision + (changed ? 1 : 0)
}

/** Whether another item of the list already has this name. */
export function nameTaken(items: Item[], name: string, exceptId?: string): boolean {
  const key = itemKey(name)
  return items.some((item) => item.id !== exceptId && itemKey(item.name) === key)
}

export interface AddFeedback {
  id: string
  name: string
  section: Item['section']
  outcome: AddOutcome
}

/** What an «add» did to each entry, to tell the user and highlight the rows. */
export function describeAdd(before: Item[], op: Extract<ListOp, { kind: 'add' }>): AddFeedback[] {
  const after = applyAdd(before, op)
  const feedback: AddFeedback[] = []
  for (const entry of op.entries) {
    const key = itemKey(entry.name)
    const item = after.find((candidate) => itemKey(candidate.name) === key)
    if (!item || feedback.some((done) => done.id === item.id)) continue
    const previous = before.find((candidate) => candidate.id === item.id)
    const outcome: AddOutcome = !previous
      ? 'added'
      : previous.boughtAt !== null && item.boughtAt === null
        ? 'restored'
        : previous.quantity !== item.quantity
          ? 'updated'
          : 'unchanged'
    feedback.push({ id: item.id, name: item.name, section: item.section, outcome })
  }
  return feedback
}

export interface ListView {
  /** Sections with something pending, in the order of the store. */
  sections: { section: Section; items: Item[] }[]
  /** What is bought, the last one first. */
  bought: Item[]
  pendingCount: number
}

export function groupList(items: Item[]): ListView {
  const pending = items.filter((item) => item.boughtAt === null)
  const bought = items
    .filter((item) => item.boughtAt !== null)
    .sort((a, b) =>
      a.boughtAt === b.boughtAt
        ? compareByArrival(a, b)
        : (a.boughtAt ?? '') < (b.boughtAt ?? '')
          ? 1
          : -1,
    )
  return {
    sections: SECTIONS.map((section) => ({
      section,
      items: pending.filter((item) => item.section === section.id),
    })).filter((group) => group.items.length > 0),
    bought,
    pendingCount: pending.length,
  }
}

type Placed = Pick<Item, 'name' | 'section'>

/**
 * What the list learns from names added (or back to pending), as the server
 * does: one time more, now, in the section they went to. The last one first.
 */
export function rememberAdded(products: Product[], added: Placed[], at: string): Product[] {
  if (added.length === 0) return products
  const keys = products.map((product) => itemKey(product.name))
  const fresh = new Map<string, Product>()
  for (const item of added) {
    const key = itemKey(item.name)
    const before = fresh.get(key) ?? products[keys.indexOf(key)]
    fresh.delete(key)
    fresh.set(key, {
      name: item.name,
      section: item.section,
      timesAdded: (before?.timesAdded ?? 0) + 1,
      lastAddedAt: at,
    })
  }
  return [
    ...[...fresh.values()].reverse(),
    ...products.filter((_, index) => !fresh.has(keys[index] ?? '')),
  ]
}

/** A name moved to another section by hand: from now on it goes there. */
export function rememberCorrection(products: Product[], item: Placed, at: string): Product[] {
  const key = itemKey(item.name)
  const known = products.find((product) => itemKey(product.name) === key)
  if (!known) return [{ ...item, timesAdded: 1, lastAddedAt: at }, ...products]
  return products.map((product) =>
    product === known ? { ...product, name: item.name, section: item.section } : product,
  )
}
