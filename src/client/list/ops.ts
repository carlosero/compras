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
  type SeenItem,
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
  | {
      kind: 'update'
      at: string
      id: string
      patch: ItemPatch
      /** How it was left on screen (see updateOp); an older version of the app did not keep it. */
      item?: SeenItem
    }
  | { kind: 'remove'; id: string }
  | { kind: 'clear'; scope: ClearScope }

type AddOp = Extract<ListOp, { kind: 'add' }>
type UpdateOp = Extract<ListOp, { kind: 'update' }>

export type OpResponse =
  | AddItemsResponse
  | UpdateItemResponse
  | RemoveItemResponse
  | ClearListResponse

/**
 * Ids that stand for an item that has another one. What is added here gets its
 * id here, but if the list already had that name (Claude added it, and this
 * device did not know), the item is the one it had, with its id.
 */
export type Aliases = ReadonlyMap<string, string>

export const NO_ALIASES: Aliases = new Map()

/** The id an item has now, given one that can stand for it. */
export function currentId(aliases: Aliases, id: string): string {
  return aliases.get(id) ?? id
}

/** From now on `from`, and all that stood for it, stand for `to`. */
function standFor(aliases: Map<string, string>, from: string, to: string): void {
  for (const [id, current] of aliases) if (current === from) aliases.set(id, to)
  aliases.set(from, to)
}

function sorted(items: Item[]): Item[] {
  return [...items].sort(compareByArrival)
}

/**
 * The same rules as the server: a name is never repeated, a known id is a
 * retry. An entry whose name was there stands for that item from then on.
 */
function applyAdd(items: Item[], op: AddOp, aliases: Map<string, string>): Item[] {
  const next = [...items]
  // Like the server: a new item always comes after the last one.
  const last = items.reduce((max, item) => Math.max(max, Date.parse(item.createdAt)), 0)
  let nextArrival = Math.max(Date.parse(op.at), last + 1)
  for (const entry of op.entries) {
    const id = currentId(aliases, entry.id)
    if (next.some((item) => item.id === id)) continue
    const key = itemKey(entry.name)
    const index = next.findIndex((item) => itemKey(item.name) === key)
    const existing = next[index]
    if (existing) {
      standFor(aliases, id, existing.id)
      const plan = planAdd(existing, entry.quantity ?? '')
      if (plan.outcome !== 'unchanged') {
        next[index] = { ...existing, quantity: plan.quantity, boughtAt: null, updatedAt: op.at }
      }
      continue
    }
    next.push({
      id,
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

/** An item after a change made at `at`. */
function patched(item: Item, patch: ItemPatch, at: string): Item {
  const { name, quantity, section, bought } = patch
  return {
    ...item,
    name: name ?? item.name,
    quantity: quantity ?? item.quantity,
    section: section ?? item.section,
    boughtAt: bought === undefined ? item.boughtAt : bought ? (item.boughtAt ?? at) : null,
    updatedAt: at,
  }
}

function applyUpdate(items: Item[], { patch, at }: UpdateOp, id: string): Item[] {
  if (patch.name !== undefined && nameTaken(items, patch.name, id)) return items
  return items.map((item) => (item.id === id ? patched(item, patch, at) : item))
}

/**
 * A change to an item on screen, with how it leaves it: when it is sent,
 * someone else can have removed the item, and what was bought still counts.
 */
export function updateOp(item: Item, patch: ItemPatch, at: string, id = item.id): UpdateOp {
  const { name, quantity, section, boughtAt: after } = patched(item, patch, at)
  // Back to pending, it says which purchase is taken back.
  const boughtAt = patch.bought === false ? item.boughtAt : after
  return { kind: 'update', at, id, patch, item: { name, quantity, section, boughtAt } }
}

/** What is sent to the server to add an entry. */
export function addInput({ guess: _guess, ...entry }: NewEntry): AddItemInput {
  return entry
}

function apply(items: Item[], op: ListOp, aliases: Map<string, string>): Item[] {
  switch (op.kind) {
    case 'add':
      return applyAdd(items, op, aliases)
    case 'update':
      return applyUpdate(items, op, currentId(aliases, op.id))
    case 'remove': {
      const id = currentId(aliases, op.id)
      return items.filter((item) => item.id !== id)
    }
    case 'clear':
      return op.scope === 'all' ? [] : items.filter((item) => item.boughtAt === null)
  }
}

/** Applies one change to the items, as the server will. */
export function applyOp(items: Item[], op: ListOp): Item[] {
  return apply(items, op, new Map())
}

interface Applied {
  items: Item[]
  /** What the ids given here to what was added stand for (see Aliases). */
  aliases: Aliases
}

/**
 * Applies several changes in order. What was done to something added here goes
 * to the item its name turned out to be, as it will on the server.
 */
export function applyOps(
  items: Item[],
  ops: readonly ListOp[],
  aliases: Aliases = NO_ALIASES,
): Applied {
  const known = new Map(aliases)
  let next = items
  for (const op of ops) next = apply(next, op, known)
  return { items: next, aliases: known }
}

/** What the screen shows: a copy of the list with the changes waiting on top. */
export interface Shown extends Applied {
  /**
   * The items that changed their id while on screen, by the ones they had, for
   * what still points to them: the sheet, «Deshacer», the focus.
   */
  moved: Aliases
}

/** What is on screen under an id has not moved, even if something else with it did. */
function withoutShown(moved: Aliases, items: Item[]): Aliases {
  const ids = new Set(items.map((item) => item.id))
  return new Map([...moved].filter(([from, to]) => from !== to && !ids.has(from)))
}

/** One change more on screen. */
export function applyShown({ items, aliases, moved }: Shown, op: ListOp): Shown {
  const next = applyOps(items, [op], aliases)
  return { ...next, moved: withoutShown(moved, next.items) }
}

/** The ids of everything these changes add, in order. */
function entryIds(ops: readonly ListOp[]): string[] {
  return ops.flatMap((op) => (op.kind === 'add' ? op.entries.map((entry) => entry.id) : []))
}

/**
 * The changes waiting over another copy of the list: a newer one, or the one
 * an answer leaves (`renamed`: the ids it gave). What was added here can be
 * another item there, or be one of its own again.
 */
export function reapply(
  before: Shown & { ops: readonly ListOp[] },
  items: Item[],
  ops: readonly ListOp[],
  renamed: Aliases = NO_ALIASES,
): Shown {
  const next = applyOps(items, ops)
  const step = new Map<string, string>()
  for (const id of entryIds(before.ops)) {
    step.set(currentId(before.aliases, id), currentId(next.aliases, currentId(renamed, id)))
  }
  const moved = [...before.moved].map(([from, to]) => [from, currentId(step, to)] as const)
  return { ...next, moved: withoutShown(new Map([...moved, ...step]), next.items) }
}

/**
 * The id a change waits with, for what the screen knows by `id`: the one it
 * was added with here, while that is waiting too. Until its answer comes, the
 * item on screen can be removed elsewhere, and what was added here takes its
 * place.
 */
export function waitingId(
  { ops, aliases, moved }: Shown & { ops: readonly ListOp[] },
  id: string,
): string {
  const current = currentId(moved, id)
  return entryIds(ops).findLast((entryId) => currentId(aliases, entryId) === current) ?? current
}

/** The ids the server gave to what was added, where they are not the ones sent. */
export function answeredIds(op: ListOp, response: OpResponse): Aliases {
  if (op.kind !== 'add') return NO_ALIASES
  const ids = new Map<string, string>()
  // One result for each entry, in the same order.
  const { results } = response as AddItemsResponse
  op.entries.forEach((entry, index) => {
    const id = results[index]?.item.id
    if (id !== undefined && id !== entry.id) ids.set(entry.id, id)
  })
  return ids
}

/** The same change, for the items by their new ids. */
export function withIds(op: ListOp, ids: Aliases): ListOp {
  if (ids.size === 0) return op
  switch (op.kind) {
    case 'add':
      return {
        ...op,
        entries: op.entries.map((entry) => ({ ...entry, id: currentId(ids, entry.id) })),
      }
    case 'update':
    case 'remove':
      return { ...op, id: currentId(ids, op.id) }
    case 'clear':
      return op
  }
}

/**
 * The server's answer to a change, folded into the last copy known from it. If
 * something else changed the list meanwhile, the copy lacks it: it keeps its
 * revision, so the next catch-up brings the whole list (also if the app closes
 * before).
 */
export function applyResponse(base: ListSnapshot, op: ListOp, response: OpResponse): ListSnapshot {
  let items = base.items
  const upsert = (item: Item) => {
    // The list never has a name twice: another item with this one is gone.
    const key = itemKey(item.name)
    const others = items.filter((other) => other.id !== item.id && itemKey(other.name) !== key)
    items = [...others, item]
  }
  switch (op.kind) {
    case 'add':
      for (const result of (response as AddItemsResponse).results) upsert(result.item)
      break
    case 'update': {
      const { item } = response as UpdateItemResponse
      // Null: someone else had removed it.
      if (item === null) items = items.filter((other) => other.id !== op.id)
      else upsert(item)
      break
    }
    case 'remove':
      items = items.filter((item) => item.id !== op.id)
      break
    case 'clear':
      items = op.scope === 'all' ? [] : items.filter((item) => item.boughtAt === null)
      break
  }
  const revision = inStep(base, op, response) ? response.revision : base.revision
  return { revision, items: sorted(items) }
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
    case 'update':
    case 'remove':
      // Only the server knows: the copy can lack what others did to the same item.
      changed = (response as UpdateItemResponse | RemoveItemResponse).changed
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
export function describeAdd(before: Item[], op: AddOp): AddFeedback[] {
  const after = applyOp(before, op)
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
