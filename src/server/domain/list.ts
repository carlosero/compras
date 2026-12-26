import { randomUUID } from 'node:crypto'
import {
  type AddItemEntry,
  type AddItemsResponse,
  type AddResult,
  addItemSchema,
  type ClearListResponse,
  type ClearScope,
  type Item,
  type ItemPatch,
  type ListSnapshot,
  MAX_ITEMS_PER_LIST,
  planAdd,
  type RemoveItemResponse,
  type SeenItem,
  type UpdateItemResponse,
} from '../../shared/item'
import { findItem, type ItemMatch } from '../../shared/match'
import type { SectionId } from '../../shared/sections'
import { classify } from '../../shared/sections/classify'
import { isOnlyQuantity, itemKey, type ParsedEntry, parseEntry } from '../../shared/text'
import type { Sql } from '../sql'
import { Products } from './products'
import { isBought, Purchases } from './purchases'

interface ItemRow {
  id: string
  list_id: string
  name: string
  name_key: string
  quantity: string
  section: SectionId
  bought_at: Date | string | null
  created_at: Date | string
  updated_at: Date | string
}

const COLUMNS = 'id, list_id, name, name_key, quantity, section, bought_at, created_at, updated_at'

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString()
}

function toItem(row: ItemRow): Item {
  return {
    id: row.id,
    name: row.name,
    quantity: row.quantity,
    section: row.section,
    boughtAt: row.bought_at === null ? null : iso(row.bought_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }
}

class ListFullError extends Error {}

/**
 * What a name (or id) given from outside the app did: the item it meant, or
 * why there was none (see findItem).
 */
export type ByName<Outcome extends string> =
  | { ref: string; outcome: Outcome; item: Item }
  | { ref: string; outcome: 'not_found' }
  | { ref: string; outcome: 'ambiguous'; candidates: Item[] }

/** `added`: it was not in the list, and now it is there, bought (see markByName). */
export type MarkOutcome = 'changed' | 'unchanged' | 'added'

export interface ByNameResponse<Outcome extends string> {
  revision: number
  results: ByName<Outcome>[]
}

/** A name that meant no item, as a result. */
function unmatched(
  ref: string,
  match: Exclude<ItemMatch, { kind: 'found' }>,
): Exclude<ByName<never>, { item: Item }> {
  return match.kind === 'ambiguous'
    ? { ref, outcome: 'ambiguous', candidates: match.candidates }
    : { ref, outcome: 'not_found' }
}

const UUID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i

/**
 * The one item a text from outside names, with its quantity in front («2
 * cafés»), or null. Several in one text are none: nothing tells «pan, café»
 * from «arroz, 1 kg», and a purchase nobody made would stay in the history. A
 * name has some letter, is more than a quantity, is not the id of an item that
 * is gone, and the list would take it from the app too.
 */
function readOneItem(text: string): ParsedEntry | null {
  const [entry, ...others] = parseEntry(text)
  if (!entry || others.length > 0 || isOnlyQuantity(text)) return null
  if (!/\p{L}/u.test(entry.name) || UUID.test(entry.name)) return null
  return addItemSchema.safeParse(entry).success ? entry : null
}

/** If a text is the id or the whole name of an item, and not a part of its name. */
function isWholeRef(item: Item, ref: string): boolean {
  return item.id === ref.trim().toLowerCase() || itemKey(item.name) === itemKey(ref)
}

/** What a new item is made of. Without a time of arrival, it goes last. */
interface NewItem {
  id?: string
  name: string
  quantity: string
  section: SectionId
  boughtAt: string | null
  createdAt?: string
}

/**
 * Everything that changes a list, for the API and the MCP alike. Every change
 * locks the list row, so the changes of one list happen one after another, and
 * raises its revision when it changed something.
 */
export class Lists {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => number = Date.now,
  ) {}

  private timestamp(): string {
    return new Date(this.now()).toISOString()
  }

  /** A time sent by a client, never later than now. */
  private notAfterNow(value: string): string {
    const time = Date.parse(value)
    return new Date(Math.min(time, this.now())).toISOString()
  }

  /** The revision alone: enough to answer «nothing changed». */
  async revision(listId: string): Promise<number> {
    const [list] = await this.sql.query<{ revision: string | number }>(
      'SELECT revision FROM lists WHERE id = $1',
      [listId],
    )
    if (!list) throw new Error(`List ${listId} does not exist`)
    return Number(list.revision)
  }

  /** The whole list, in order of arrival, together with its revision. */
  async snapshot(listId: string): Promise<ListSnapshot> {
    return this.sql.transaction(async (tx) => {
      // FOR SHARE waits for a change in progress and holds the next one back
      // until both reads are done, so the items match the revision.
      const [list] = await tx.query<{ revision: string | number }>(
        'SELECT revision FROM lists WHERE id = $1 FOR SHARE',
        [listId],
      )
      if (!list) throw new Error(`List ${listId} does not exist`)
      const rows = await tx.query<ItemRow>(
        `SELECT ${COLUMNS} FROM items WHERE list_id = $1 ORDER BY created_at, id`,
        [listId],
      )
      return { revision: Number(list.revision), items: rows.map(toItem) }
    })
  }

  /**
   * Keeps the time zone the app says, which gives each purchase its day. The
   * app says it every few seconds: the same one neither writes nor locks. The
   * first one also moves what was counted in UTC; the next ones (a trip) only
   * count from then on. The revision stays: the list did not change.
   */
  async setTimeZone(listId: string, timeZone: string): Promise<void> {
    const [known] = await this.sql.query<{ time_zone: string | null }>(
      'SELECT time_zone FROM lists WHERE id = $1',
      [listId],
    )
    if (known?.time_zone === timeZone) return
    await this.sql.transaction(async (tx) => {
      const [list] = await tx.query<{ time_zone: string | null }>(
        'SELECT time_zone FROM lists WHERE id = $1 FOR UPDATE',
        [listId],
      )
      if (!list) throw new Error(`List ${listId} does not exist`)
      await tx.query('UPDATE lists SET time_zone = $2 WHERE id = $1', [listId, timeZone])
      if (list.time_zone === null) await new Purchases(tx).moveToZone(listId, timeZone)
    })
  }

  /**
   * Runs `fn` with the list locked, and its time zone, and raises the revision
   * if it changed something.
   */
  private change<T>(
    listId: string,
    fn: (tx: Sql, timeZone: string | null) => Promise<{ changed: boolean; value: T }>,
  ): Promise<{ revision: number; changed: boolean; value: T }> {
    return this.sql.transaction(async (tx) => {
      const [list] = await tx.query<{ revision: string | number; time_zone: string | null }>(
        'SELECT revision, time_zone FROM lists WHERE id = $1 FOR UPDATE',
        [listId],
      )
      if (!list) throw new Error(`List ${listId} does not exist`)
      const { changed, value } = await fn(tx, list.time_zone)
      if (!changed) return { revision: Number(list.revision), changed, value }
      const [bumped] = await tx.query<{ revision: string | number }>(
        'UPDATE lists SET revision = revision + 1 WHERE id = $1 RETURNING revision',
        [listId],
      )
      return { revision: Number(bumped?.revision), changed, value }
    })
  }

  /**
   * What creates the items of one change, in a list with `count` items, the
   * last one from `last`. Past 500 it throws ListFullError, which undoes the
   * whole change.
   */
  private inserter(
    tx: Sql,
    listId: string,
    now: string,
    { count, last }: { count: number; last: string | null },
  ): (entry: NewItem) => Promise<Item> {
    let total = count
    // The order of arrival: every new item comes at least a millisecond
    // after the last one, whatever the clock says.
    let nextArrival = Math.max(this.now(), last ? Date.parse(last) + 1 : 0)
    return async (entry) => {
      if (total >= MAX_ITEMS_PER_LIST) throw new ListFullError()
      const [row] = await tx.query<ItemRow>(
        `INSERT INTO items
           (id, list_id, name, name_key, quantity, section, bought_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${COLUMNS}`,
        [
          entry.id ?? randomUUID(),
          listId,
          entry.name,
          itemKey(entry.name),
          entry.quantity,
          entry.section,
          entry.boughtAt,
          entry.createdAt ?? new Date(nextArrival++).toISOString(),
          now,
        ],
      )
      if (!row) throw new Error('INSERT returned no item')
      total++
      return toItem(row)
    }
  }

  /**
   * Adds several items in order. A name already in the list is not repeated
   * (see planAdd). A known id is a retry: it changes nothing. All or nothing:
   * past 500 items, none is added. An entry without a section goes where
   * classify says, with what the list learned; and every name added (or back
   * to pending) is remembered, except what «Deshacer» brings back. It never
   * touches the purchases: what «Deshacer» brings back bought already has its own.
   */
  async addItems(listId: string, entries: AddItemEntry[]): Promise<AddItemsResponse | 'list_full'> {
    try {
      const { revision, value } = await this.change(listId, async (tx) => {
        const products = new Products(tx)
        const learned = await products.sections(
          listId,
          entries.filter((entry) => !entry.section).map((entry) => itemKey(entry.name)),
        )
        const [stats] = await tx.query<{ n: number; last: Date | string | null }>(
          'SELECT count(*)::int AS n, max(created_at) AS last FROM items WHERE list_id = $1',
          [listId],
        )
        let changed = false
        const now = this.timestamp()
        const insert = this.inserter(tx, listId, now, {
          count: Number(stats?.n ?? 0),
          last: stats?.last ? iso(stats.last) : null,
        })
        const results: AddResult[] = []
        // What the list learns from this change: added, or back to pending.
        const remembered: Item[] = []

        for (const entry of entries) {
          let id = entry.id
          if (id) {
            const [byId] = await tx.query<ItemRow>(`SELECT ${COLUMNS} FROM items WHERE id = $1`, [
              id,
            ])
            if (byId?.list_id === listId) {
              results.push({ item: toItem(byId), outcome: 'unchanged' })
              continue
            }
            // An id taken in another list is never revealed or touched: use a new one.
            if (byId) id = undefined
          }

          const key = itemKey(entry.name)
          const [byKey] = await tx.query<ItemRow>(
            `SELECT ${COLUMNS} FROM items WHERE list_id = $1 AND name_key = $2`,
            [listId, key],
          )
          if (byKey) {
            const existing = toItem(byKey)
            const plan = planAdd(existing, entry.quantity ?? '')
            if (plan.outcome === 'unchanged') {
              results.push({ item: existing, outcome: 'unchanged' })
              continue
            }
            const [row] = await tx.query<ItemRow>(
              `UPDATE items SET quantity = $3, bought_at = NULL, updated_at = $4
               WHERE list_id = $1 AND id = $2
               RETURNING ${COLUMNS}`,
              [listId, byKey.id, plan.quantity, now],
            )
            if (!row) throw new Error('UPDATE returned no item')
            const item = toItem(row)
            results.push({ item, outcome: plan.outcome })
            if (plan.outcome === 'restored' && !entry.createdAt) remembered.push(item)
            changed = true
            continue
          }

          const item = await insert({
            id,
            name: entry.name,
            quantity: entry.quantity ?? '',
            section: entry.section ?? classify(entry.name, learned),
            boughtAt: entry.boughtAt ? this.notAfterNow(entry.boughtAt) : null,
            createdAt: entry.createdAt ? this.notAfterNow(entry.createdAt) : undefined,
          })
          results.push({ item, outcome: 'added' })
          // «Deshacer» brings back what was there: it teaches nothing new.
          if (!entry.createdAt) remembered.push(item)
          changed = true
        }

        for (const item of remembered) await products.added(listId, item, now)
        if (remembered.length > 0) await products.trim(listId)
        return { changed, value: results }
      })
      return { revision, results: value }
    } catch (error) {
      if (error instanceof ListFullError) return 'list_full'
      throw error
    }
  }

  /**
   * Renames, changes the quantity or the section, or marks as bought or
   * pending. A change of section is a correction the list remembers. `at` is
   * when it was done on the device, for the purchase: without signal it can
   * arrive hours later. Without it, now. `seen` is how the device left the
   * item: if it is no longer in the list, only its purchase changes (see
   * updateGone) and the answer has no item. Without it, it is not found.
   */
  async updateItem(
    listId: string,
    id: string,
    patch: ItemPatch,
    at?: string,
    seen?: SeenItem,
  ): Promise<UpdateItemResponse | 'not_found' | 'name_taken'> {
    const { revision, changed, value } = await this.change(
      listId,
      async (
        tx,
        timeZone,
      ): Promise<{ changed: boolean; value: Item | null | 'not_found' | 'name_taken' }> => {
        const [current] = await tx.query<ItemRow>(
          `SELECT ${COLUMNS} FROM items WHERE list_id = $1 AND id = $2`,
          [listId, id],
        )
        const now = this.timestamp()
        const doneAt = at === undefined ? now : this.notAfterNow(at)
        if (!current) {
          if (!seen) return { changed: false, value: 'not_found' }
          const when = { doneAt, markedAt: at ?? now, timeZone }
          await this.updateGone(tx, listId, { ...seen, id }, patch.bought, when)
          return { changed: false, value: null }
        }

        const name = patch.name ?? current.name
        const key = itemKey(name)
        if (key !== current.name_key) {
          const [other] = await tx.query<{ id: string }>(
            'SELECT id FROM items WHERE list_id = $1 AND name_key = $2',
            [listId, key],
          )
          if (other) return { changed: false, value: 'name_taken' }
        }

        const before = toItem(current)
        const quantity = patch.quantity ?? before.quantity
        const section = patch.section ?? before.section
        const boughtAt =
          patch.bought === undefined
            ? before.boughtAt
            : patch.bought
              ? (before.boughtAt ?? doneAt)
              : null
        // Unmarked without signal, and added again from elsewhere since: it is
        // pending already, but the purchase that was a mistake is still there.
        if (patch.bought === false && !isBought(before) && seen?.boughtAt) {
          await new Purchases(tx).takeBack(listId, id, seen.boughtAt, doneAt)
        }
        if (
          name === before.name &&
          quantity === before.quantity &&
          section === before.section &&
          boughtAt === before.boughtAt
        ) {
          return { changed: false, value: before }
        }

        const [row] = await tx.query<ItemRow>(
          `UPDATE items
           SET name = $3, name_key = $4, quantity = $5, section = $6, bought_at = $7, updated_at = $8
           WHERE list_id = $1 AND id = $2
           RETURNING ${COLUMNS}`,
          [listId, id, name, key, quantity, section, boughtAt, now],
        )
        if (!row) throw new Error('UPDATE returned no item')
        const item = toItem(row)
        // Moved by hand: the next time, that name goes straight there.
        if (section !== before.section) {
          const products = new Products(tx)
          await products.corrected(listId, item, now)
          await products.trim(listId)
        }
        const purchases = new Purchases(tx)
        if (isBought(before)) {
          if (isBought(item)) await purchases.edited(listId, item, doneAt)
          else await purchases.unmarked(listId, before, doneAt)
        } else if (isBought(item)) {
          await purchases.bought(listId, item, timeZone, at ?? now)
          await purchases.trim(listId)
        }
        return { changed: true, value: item }
      },
    )
    return typeof value === 'string' ? value : { revision, item: value, changed }
  }

  /**
   * A change of an item that someone removed meanwhile: what it says of its
   * purchase still counts. The list, what it learned and its revision stay as
   * they are, also if the same name was added again: that is another item.
   */
  private async updateGone(
    tx: Sql,
    listId: string,
    item: SeenItem & { id: string },
    bought: boolean | undefined,
    { doneAt, markedAt, timeZone }: { doneAt: string; markedAt: string; timeZone: string | null },
  ): Promise<void> {
    const purchases = new Purchases(tx)
    if (bought) {
      // Claude marked it and removed it while the phone had no signal: once is enough.
      if (await purchases.hasNear(listId, item.id, doneAt)) return
      await purchases.bought(listId, { ...item, boughtAt: doneAt }, timeZone, markedAt)
      await purchases.trim(listId)
    } else if (item.boughtAt === null) {
      // It was pending: there is no purchase to correct.
    } else if (bought === false) {
      await purchases.takeBack(listId, item.id, item.boughtAt, doneAt)
    } else {
      await purchases.edited(listId, { ...item, boughtAt: item.boughtAt }, doneAt)
    }
  }

  /** The items of a list in order of arrival, inside a change. */
  private async itemsOf(tx: Sql, listId: string): Promise<Item[]> {
    const rows = await tx.query<ItemRow>(
      `SELECT ${COLUMNS} FROM items WHERE list_id = $1 ORDER BY created_at, id`,
      [listId],
    )
    return rows.map(toItem)
  }

  /**
   * Marks as bought (or back to pending) the items named, by name or id, all
   * in one change. A name that fits no item, or several, changes nothing and
   * comes back as such. An item named twice changes once.
   *
   * With `addMissing`, what was bought without being in the list is added to it
   * already bought. One text, one item: a text that means no item is read
   * without its quantity («2 cafés»), and that name is looked for again before
   * adding it. One that fits several items, or that names no single item (see
   * readOneItem), never adds or marks anything. All or nothing: past 500 items,
   * nothing changes.
   */
  async markByName(
    listId: string,
    refs: string[],
    bought: boolean,
    { addMissing = false }: { addMissing?: boolean } = {},
  ): Promise<ByNameResponse<MarkOutcome> | 'list_full'> {
    try {
      const { revision, value } = await this.change(listId, async (tx, timeZone) => {
        const items = await this.itemsOf(tx, listId)
        const products = new Products(tx)
        const purchases = new Purchases(tx)
        const done = new Map<string, { outcome: MarkOutcome; item: Item }>()
        const results: ByName<MarkOutcome>[] = []
        const now = this.timestamp()
        const insert = this.inserter(tx, listId, now, {
          count: items.length,
          last: items.at(-1)?.createdAt ?? null,
        })

        const mark = async (current: Item) => {
          const known = done.get(current.id)
          if (known) return known
          let result: { outcome: MarkOutcome; item: Item } = { outcome: 'unchanged', item: current }
          if (isBought(current) !== bought) {
            const [row] = await tx.query<ItemRow>(
              `UPDATE items SET bought_at = $3, updated_at = $4
               WHERE list_id = $1 AND id = $2
               RETURNING ${COLUMNS}`,
              [listId, current.id, bought ? now : null, now],
            )
            if (!row) throw new Error('UPDATE returned no item')
            const item = toItem(row)
            if (isBought(item)) await purchases.bought(listId, item, timeZone, now)
            else if (isBought(current)) await purchases.unmarked(listId, current, now)
            result = { outcome: 'changed', item }
          }
          done.set(current.id, result)
          return result
        }

        // By key, apart from `items`: names are looked for in the list as it
        // was, so «café molido» and «café» are two in whatever order they come.
        const added = new Map<string, { outcome: MarkOutcome; item: Item }>()
        const addBought = async ({ name, quantity }: ParsedEntry) => {
          const key = itemKey(name)
          const known = added.get(key)
          if (known) return known
          const section = classify(name, await products.sections(listId, [key]))
          const item = await insert({ name, quantity, section, boughtAt: now })
          if (isBought(item)) await purchases.bought(listId, item, timeZone, now)
          await products.added(listId, item, now)
          const result = { outcome: 'added' as const, item }
          added.set(key, result)
          return result
        }

        for (const ref of refs) {
          let match = findItem(items, ref)
          const entry = bought && addMissing ? readOneItem(ref) : null
          if (entry && match.kind === 'not_found') match = findItem(items, entry.name)
          // What does not name one item («pan, leche», «1 galón») is no part of
          // a name either: it would mark «Pan de leche» or «Agua 1 galón».
          if (bought && addMissing && !entry && match.kind === 'found') {
            if (!isWholeRef(match.item, ref)) match = { kind: 'not_found' }
          }
          if (match.kind === 'found') {
            results.push({ ref, ...(await mark(match.item)) })
          } else if (entry && match.kind === 'not_found') {
            results.push({ ref, ...(await addBought(entry)) })
          } else {
            results.push(unmatched(ref, match))
          }
        }
        const changed =
          added.size > 0 || [...done.values()].some((result) => result.outcome === 'changed')
        if (added.size > 0) await products.trim(listId)
        if (changed && bought) await purchases.trim(listId)
        return { changed, value: results }
      })
      return { revision, results: value }
    } catch (error) {
      if (error instanceof ListFullError) return 'list_full'
      throw error
    }
  }

  /** Removes the items named, by name or id, all in one change (see markByName). */
  async removeByName(listId: string, refs: string[]): Promise<ByNameResponse<'removed'>> {
    const { revision, value } = await this.change(listId, async (tx) => {
      const items = await this.itemsOf(tx, listId)
      const results = refs.map((ref): ByName<'removed'> => {
        const match = findItem(items, ref)
        return match.kind === 'found'
          ? { ref, outcome: 'removed', item: match.item }
          : unmatched(ref, match)
      })
      const ids = [
        ...new Set(
          results.flatMap((result) => (result.outcome === 'removed' ? [result.item.id] : [])),
        ),
      ]
      for (const id of ids) {
        await tx.query('DELETE FROM items WHERE list_id = $1 AND id = $2', [listId, id])
      }
      return { changed: ids.length > 0, value: results }
    })
    return { revision, results: value }
  }

  /** Removes an item; removing one that is not there is not an error. */
  async removeItem(listId: string, id: string): Promise<RemoveItemResponse> {
    const { revision, changed } = await this.change(listId, async (tx) => {
      const rows = await tx.query<{ id: string }>(
        'DELETE FROM items WHERE list_id = $1 AND id = $2 RETURNING id',
        [listId, id],
      )
      return { changed: rows.length > 0, value: null }
    })
    return { revision, changed }
  }

  /** Removes what is bought, or everything. */
  async clear(listId: string, scope: ClearScope): Promise<ClearListResponse> {
    const onlyBought = scope === 'bought' ? 'AND bought_at IS NOT NULL' : ''
    const { revision, value } = await this.change(listId, async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `DELETE FROM items WHERE list_id = $1 ${onlyBought} RETURNING id`,
        [listId],
      )
      return { changed: rows.length > 0, value: rows.length }
    })
    return { revision, removed: value }
  }
}
