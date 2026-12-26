import type { Item } from '../../shared/item'
import { itemKey } from '../../shared/text'
import { dayIn } from '../../shared/timezone'
import type { Sql } from '../sql'

/** Years of shopping: past it, a list forgets what was bought longest ago. */
export const MAX_PURCHASES_PER_LIST = 50_000

/**
 * How long a purchase can still be corrected. Until then, unmarking or editing
 * the item fixes a mistake; from then on, it is about the next time.
 */
export const CORRECTION_WINDOW_MS = 12 * 60 * 60 * 1000

/**
 * How far behind the clock of a phone can run: what Claude just marked, with
 * the time of the server, can be unmarked there «before» it was bought.
 */
export const CLOCK_SKEW_MS = 5 * 60 * 1000

interface PurchaseTime {
  /** A bigint: `pg` gives it as text, PGlite as a number. */
  id: string | number
  bought_at: Date | string
}

/** An item that is, or was until this change, bought. */
export type BoughtItem = Item & { boughtAt: string }

/** What a purchase keeps of an item, also of one that is no longer in the list. */
type BoughtDetails = Omit<BoughtItem, 'createdAt' | 'updatedAt'>

export function isBought(item: Item): item is BoughtItem {
  return item.boughtAt !== null
}

/**
 * What was bought and when: it stays when the item is removed or goes back to
 * pending. The list's changes call it inside their own transaction, with the
 * list locked (`new Purchases(tx)`); nothing else writes in `purchases`.
 */
export class Purchases {
  constructor(private readonly sql: Sql) {}

  /**
   * Pending to bought: a purchase with the item as it is now, on its day in
   * the time zone of the list. `markedAt` is the moment the device said, not
   * cut to now as `boughtAt` is: a retry brings the same one, so it does not
   * count twice even if the item went back to pending in between.
   */
  async bought(
    listId: string,
    item: BoughtDetails,
    timeZone: string | null,
    markedAt: string,
  ): Promise<void> {
    await this.sql.query(
      `INSERT INTO purchases
         (list_id, item_id, name, name_key, quantity, section, bought_at, bought_on, marked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (list_id, item_id, marked_at) DO NOTHING`,
      [
        listId,
        item.id,
        item.name,
        itemKey(item.name),
        item.quantity,
        item.section,
        item.boughtAt,
        dayIn(timeZone, item.boughtAt),
        markedAt,
      ],
    )
  }

  /**
   * If the item has a purchase less than 12 hours from `at`, before or after:
   * for an item that is no longer in the list, marking it is about that one.
   */
  async hasNear(listId: string, itemId: string, at: string): Promise<boolean> {
    const rows = await this.sql.query(
      `SELECT 1 FROM purchases
       WHERE list_id = $1 AND item_id = $2
         AND abs(extract(epoch FROM bought_at - $3::timestamptz)) * 1000 < $4
       LIMIT 1`,
      [listId, itemId, at, CORRECTION_WINDOW_MS],
    )
    return rows.length > 0
  }

  /**
   * Bought to pending: soon after, it was a mistake; later, it is needed again.
   * Unmarked without signal and bought since from elsewhere, it was about an
   * earlier purchase: this one stays.
   */
  async unmarked(listId: string, before: BoughtItem, at: string): Promise<void> {
    const purchase = await this.correctable(listId, before, at)
    if (!purchase || purchase.elapsed < -CLOCK_SKEW_MS) return
    await this.sql.query('DELETE FROM purchases WHERE list_id = $1 AND id = $2', [
      listId,
      purchase.id,
    ])
  }

  /**
   * The same for an item that is no longer bought there, or not even in the
   * list. Only the purchase made at `boughtAt`, as the device said it or as it was kept: a retry finds
   * nothing, and does not take back an earlier one.
   */
  async takeBack(listId: string, itemId: string, boughtAt: string, at: string): Promise<void> {
    await this.sql.query(
      `DELETE FROM purchases
       WHERE list_id = $1 AND item_id = $2 AND $3::timestamptz IN (bought_at, marked_at)
         AND extract(epoch FROM $4::timestamptz - bought_at) * 1000 >= $5
         AND extract(epoch FROM $4::timestamptz - bought_at) * 1000 < $6`,
      [listId, itemId, boughtAt, at, -CLOCK_SKEW_MS, CORRECTION_WINDOW_MS],
    )
  }

  /**
   * Edited while bought: soon after, its purchase was that too (and also if it
   * was edited before buying it and arrives now). Its date never changes.
   */
  async edited(listId: string, item: BoughtDetails, at: string): Promise<void> {
    const purchase = await this.correctable(listId, item, at)
    if (!purchase) return
    await this.sql.query(
      `UPDATE purchases SET name = $3, name_key = $4, quantity = $5, section = $6
       WHERE list_id = $1 AND id = $2`,
      [listId, purchase.id, item.name, itemKey(item.name), item.quantity, item.section],
    )
  }

  /**
   * The purchase of a bought item, if a change made at `at` can still correct
   * it, and how long after it that was. It is the one with the item's time;
   * without it, the last one of the item: with a clock that runs ahead, a
   * retry or «Deshacer» can bring a time the server had cut.
   */
  private async correctable(
    listId: string,
    item: BoughtDetails,
    at: string,
  ): Promise<{ id: PurchaseTime['id']; elapsed: number } | null> {
    const [purchase] = await this.sql.query<PurchaseTime>(
      `SELECT id, bought_at FROM purchases WHERE list_id = $1 AND item_id = $2
       ORDER BY (bought_at = $3) DESC, id DESC LIMIT 1`,
      [listId, item.id, item.boughtAt],
    )
    if (!purchase) return null
    const elapsed = Date.parse(at) - new Date(purchase.bought_at).getTime()
    return elapsed < CORRECTION_WINDOW_MS ? { id: purchase.id, elapsed } : null
  }

  /** Past the limit, forgets what was bought longest ago. */
  async trim(listId: string): Promise<void> {
    const [stats] = await this.sql.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM purchases WHERE list_id = $1',
      [listId],
    )
    if (Number(stats?.n ?? 0) <= MAX_PURCHASES_PER_LIST) return
    await this.sql.query(
      `DELETE FROM purchases WHERE list_id = $1 AND id IN (
         SELECT id FROM purchases WHERE list_id = $1
         ORDER BY bought_at DESC, id DESC
         OFFSET $2
       )`,
      [listId, MAX_PURCHASES_PER_LIST],
    )
  }

  /** The list's first time zone: what was counted in UTC until now goes to its day there. */
  async moveToZone(listId: string, timeZone: string): Promise<void> {
    const rows = await this.sql.query<PurchaseTime>(
      'SELECT id, bought_at FROM purchases WHERE list_id = $1',
      [listId],
    )
    await this.sql.query(
      `UPDATE purchases AS p SET bought_on = moved.day::date
       FROM unnest($2::text[], $3::text[]) AS moved (id, day)
       WHERE p.list_id = $1 AND p.id = moved.id::bigint AND p.bought_on <> moved.day::date`,
      [
        listId,
        rows.map((row) => String(row.id)),
        rows.map((row) => dayIn(timeZone, new Date(row.bought_at).getTime())),
      ],
    )
  }
}
