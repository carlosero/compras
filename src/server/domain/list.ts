import { randomUUID } from 'node:crypto'
import {
  type AddItemEntry,
  type AddItemsResponse,
  type AddResult,
  type ClearListResponse,
  type ClearScope,
  type Item,
  type ItemPatch,
  type ListSnapshot,
  MAX_ITEMS_PER_LIST,
  planAdd,
  type RemoveItemResponse,
  type UpdateItemResponse,
} from '../../shared/item'
import { findItem, type ItemMatch } from '../../shared/match'
import type { SectionId } from '../../shared/sections'
import { classify } from '../../shared/sections/classify'
import { itemKey } from '../../shared/text'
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

export type MarkOutcome = 'changed' | 'unchanged'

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
  ): Promise<{ revision: number; value: T }> {
    return this.sql.transaction(async (tx) => {
      const [list] = await tx.query<{ revision: string | number; time_zone: string | null }>(
        'SELECT revision, time_zone FROM lists WHERE id = $1 FOR UPDATE',
        [listId],
      )
      if (!list) throw new Error(`List ${listId} does not exist`)
      const { changed, value } = await fn(tx, list.time_zone)
      if (!changed) return { revision: Number(list.revision), value }
      const [bumped] = await tx.query<{ revision: string | number }>(
        'UPDATE lists SET revision = revision + 1 WHERE id = $1 RETURNING revision',
        [listId],
      )
      return { revision: Number(bumped?.revision), value }
    })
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
        let count = Number(stats?.n ?? 0)
        // The order of arrival: every new item comes at least a millisecond
        // after the last one, whatever the clock says.
        let nextArrival = Math.max(this.now(), stats?.last ? Date.parse(iso(stats.last)) + 1 : 0)
        let changed = false
        const now = this.timestamp()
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

          if (count >= MAX_ITEMS_PER_LIST) throw new ListFullError()
          const [row] = await tx.query<ItemRow>(
            `INSERT INTO items
               (id, list_id, name, name_key, quantity, section, bought_at, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING ${COLUMNS}`,
            [
              id ?? randomUUID(),
              listId,
              entry.name,
              key,
              entry.quantity ?? '',
              entry.section ?? classify(entry.name, learned),
              entry.boughtAt ? this.notAfterNow(entry.boughtAt) : null,
              entry.createdAt
                ? this.notAfterNow(entry.createdAt)
                : new Date(nextArrival++).toISOString(),
              now,
            ],
          )
          if (!row) throw new Error('INSERT returned no item')
          const item = toItem(row)
          results.push({ item, outcome: 'added' })
          // «Deshacer» brings back what was there: it teaches nothing new.
          if (!entry.createdAt) remembered.push(item)
          count++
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
   * arrive hours later. Without it, now.
   */
  async updateItem(
    listId: string,
    id: string,
    patch: ItemPatch,
    at?: string,
  ): Promise<UpdateItemResponse | 'not_found' | 'name_taken'> {
    const { revision, value } = await this.change(
      listId,
      async (
        tx,
        timeZone,
      ): Promise<{ changed: boolean; value: Item | 'not_found' | 'name_taken' }> => {
        const [current] = await tx.query<ItemRow>(
          `SELECT ${COLUMNS} FROM items WHERE list_id = $1 AND id = $2`,
          [listId, id],
        )
        if (!current) return { changed: false, value: 'not_found' }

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
        const now = this.timestamp()
        const doneAt = at === undefined ? now : this.notAfterNow(at)
        const quantity = patch.quantity ?? before.quantity
        const section = patch.section ?? before.section
        const boughtAt =
          patch.bought === undefined
            ? before.boughtAt
            : patch.bought
              ? (before.boughtAt ?? doneAt)
              : null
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
    return typeof value === 'string' ? value : { revision, item: value }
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
   */
  async markByName(
    listId: string,
    refs: string[],
    bought: boolean,
  ): Promise<ByNameResponse<MarkOutcome>> {
    const { revision, value } = await this.change(listId, async (tx, timeZone) => {
      const items = await this.itemsOf(tx, listId)
      const purchases = new Purchases(tx)
      const done = new Map<string, { outcome: MarkOutcome; item: Item }>()
      const results: ByName<MarkOutcome>[] = []
      const now = this.timestamp()
      for (const ref of refs) {
        const match = findItem(items, ref)
        if (match.kind !== 'found') {
          results.push(unmatched(ref, match))
          continue
        }
        let result = done.get(match.item.id)
        if (!result) {
          if ((match.item.boughtAt !== null) === bought) {
            result = { outcome: 'unchanged', item: match.item }
          } else {
            const [row] = await tx.query<ItemRow>(
              `UPDATE items SET bought_at = $3, updated_at = $4
               WHERE list_id = $1 AND id = $2
               RETURNING ${COLUMNS}`,
              [listId, match.item.id, bought ? now : null, now],
            )
            if (!row) throw new Error('UPDATE returned no item')
            const item = toItem(row)
            if (isBought(item)) await purchases.bought(listId, item, timeZone, now)
            else if (isBought(match.item)) await purchases.unmarked(listId, match.item, now)
            result = { outcome: 'changed', item }
          }
          done.set(match.item.id, result)
        }
        results.push({ ref, ...result })
      }
      const changed = [...done.values()].some((result) => result.outcome === 'changed')
      if (changed && bought) await purchases.trim(listId)
      return { changed, value: results }
    })
    return { revision, results: value }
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
    const { revision } = await this.change(listId, async (tx) => {
      const rows = await tx.query<{ id: string }>(
        'DELETE FROM items WHERE list_id = $1 AND id = $2 RETURNING id',
        [listId, id],
      )
      return { changed: rows.length > 0, value: null }
    })
    return { revision }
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
