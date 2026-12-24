import {
  addMonths,
  everyDays,
  monthOf,
  type Period,
  type PeriodSummary,
  type ProductHistory,
  type ProductTimes,
  type PurchaseEntry,
  periodOf,
  yearBefore,
} from '../../shared/purchases'
import type { SectionId } from '../../shared/sections'
import { itemKey } from '../../shared/text'
import { dayIn } from '../../shared/timezone'
import type { Sql } from '../sql'

/** One product by its name, or all the ones that have the words of any of the texts. */
export type ProductQuery = { name: string } | { search: string[] }

export interface ProductOptions {
  /** Without it, the whole history. */
  period?: Period
  /** How many purchases to bring, at most. */
  limit: number
}

/** Postgres reads these as days before and after any other. */
const ALWAYS: Period = { from: '-infinity', to: 'infinity' }

const MONTHS_SHOWN = 12

/** What a product adds up to, or all of them together (`is_total`). */
interface SummaryRow {
  is_total: boolean
  name: string
  section: SectionId
  times: number
  /** `pg` reads a `date` as local midnight: the days always come as text. */
  last_bought_on: string | null
  /** The different days of the last 12 months, and the ends of them. */
  days: number
  first_day: string | null
  last_day: string | null
}

const everyDaysOf = (row: SummaryRow) =>
  row.first_day && row.last_day ? everyDays(row.days, row.first_day, row.last_day) : null

/**
 * What the purchases say: what was bought in a period, and when and how often
 * a product is. It only reads; the ones that write are the list's changes
 * (see Purchases). The database does the adding up: a list can have 50,000.
 */
export class History {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => number = Date.now,
  ) {}

  /** Today where the list is; in UTC while its time zone is not known. */
  today(listId: string): Promise<string> {
    return this.todayIn(this.sql, listId)
  }

  private async todayIn(sql: Sql, listId: string, lock: 'FOR SHARE' | '' = ''): Promise<string> {
    const [list] = await sql.query<{ time_zone: string | null }>(
      `SELECT time_zone FROM lists WHERE id = $1 ${lock}`,
      [listId],
    )
    if (!list) throw new Error(`List ${listId} does not exist`)
    return dayIn(list.time_zone, this.now())
  }

  /** What was bought in a period, the most bought first. */
  async period(listId: string, period: Period): Promise<PeriodSummary> {
    const today = await this.today(listId)
    const { times, products } = await this.summary(this.sql, listId, null, period, today)
    return { from: period.from, to: period.to, times, products }
  }

  /** The detail of a product, or of several added up, in all the history or in a period. */
  async product(
    listId: string,
    query: ProductQuery,
    { period, limit }: ProductOptions,
  ): Promise<ProductHistory> {
    return this.sql.transaction(async (tx) => {
      // As in Lists.snapshot: no purchase comes in between one query and the next.
      const today = await this.todayIn(tx, listId, 'FOR SHARE')
      const keys = 'name' in query ? [itemKey(query.name)] : await this.search(tx, listId, query)
      const summary = await this.summary(tx, listId, keys, period ?? ALWAYS, today)
      const thisMonth = monthOf(today)
      const lastMonths: Period = {
        from: periodOf(addMonths(thisMonth, 1 - MONTHS_SHOWN)).from,
        to: periodOf(thisMonth).to,
      }
      const months = await this.months(tx, listId, keys, period ?? lastMonths)
      const purchases = await this.last(tx, listId, keys, period ?? ALWAYS, limit)
      return { ...summary, months, purchases }
    })
  }

  /** The month of the first purchase; null when there is none. */
  async firstMonth(listId: string): Promise<string | null> {
    const [first] = await this.sql.query<{ month: string | null }>(
      `SELECT to_char(min(bought_on), 'YYYY-MM') AS month FROM purchases WHERE list_id = $1`,
      [listId],
    )
    return first?.month ?? null
  }

  /** The keys bought that have all the words of any of the texts, in any order (as findItem). */
  private async search(sql: Sql, listId: string, query: { search: string[] }): Promise<string[]> {
    // Without words, a text would fit every name.
    const texts = query.search.map(itemKey).filter(Boolean)
    const rows = await sql.query<{ name_key: string }>(
      `SELECT DISTINCT name_key FROM purchases
       WHERE list_id = $1 AND EXISTS (
         SELECT FROM unnest($2::text[]) AS wanted (key)
         WHERE string_to_array(name_key, ' ') @> string_to_array(wanted.key, ' ')
       )`,
      [listId, texts],
    )
    return rows.map((row) => row.name_key)
  }

  /**
   * What each product adds up to in the period, and all of them together;
   * `keys` null is every product. How often is always from the last 12 months:
   * without an end, because a purchase can be on a day after today (bought in
   * Tokyo, and back).
   */
  private async summary(
    sql: Sql,
    listId: string,
    keys: string[] | null,
    period: Period,
    today: string,
  ): Promise<Pick<ProductHistory, 'products' | 'times' | 'everyDays' | 'lastBoughtOn'>> {
    const inPeriod = 'FILTER (WHERE bought_on BETWEEN $3::date AND $4::date)'
    const inYear = 'FILTER (WHERE bought_on > $5::date)'
    const newest = `ORDER BY bought_at DESC, id DESC) ${inPeriod}`
    const rows = await sql.query<SummaryRow>(
      `SELECT GROUPING(name_key) = 1 AS is_total,
              (array_agg(name ${newest})[1] AS name,
              (array_agg(section ${newest})[1] AS section,
              (count(*) ${inPeriod})::int AS times,
              to_char((array_agg(bought_on ${newest})[1], 'YYYY-MM-DD') AS last_bought_on,
              (count(DISTINCT bought_on) ${inYear})::int AS days,
              to_char(min(bought_on) ${inYear}, 'YYYY-MM-DD') AS first_day,
              to_char(max(bought_on) ${inYear}, 'YYYY-MM-DD') AS last_day
       FROM purchases
       WHERE list_id = $1 AND ($2::text[] IS NULL OR name_key = ANY($2::text[]))
       GROUP BY GROUPING SETS ((name_key), ())
       ORDER BY times DESC, max(bought_at) ${inPeriod} DESC, name_key`,
      [listId, keys, period.from, period.to, yearBefore(today)],
    )
    const total = rows.find((row) => row.is_total)
    const products: ProductTimes[] = []
    for (const row of rows) {
      // Without a last day, it was not bought in the period.
      if (row.is_total || row.last_bought_on === null) continue
      products.push({
        name: row.name,
        section: row.section,
        times: row.times,
        lastBoughtOn: row.last_bought_on,
        everyDays: everyDaysOf(row),
      })
    }
    return {
      products,
      times: total?.times ?? 0,
      everyDays: total ? everyDaysOf(total) : null,
      lastBoughtOn: total?.last_bought_on ?? null,
    }
  }

  /** The times in each month of the period, or in its last 12, with the empty ones. */
  private async months(
    sql: Sql,
    listId: string,
    keys: string[],
    period: Period,
  ): Promise<ProductHistory['months']> {
    const rows = await sql.query<{ month: string; times: number }>(
      `SELECT to_char(bought_on, 'YYYY-MM') AS month, count(*)::int AS times FROM purchases
       WHERE list_id = $1 AND name_key = ANY($2::text[])
         AND bought_on BETWEEN $3::date AND $4::date
       GROUP BY 1`,
      [listId, keys, period.from, period.to],
    )
    const times = new Map(rows.map((row) => [row.month, row.times]))
    const last = monthOf(period.to)
    const months: ProductHistory['months'] = []
    for (let n = 1 - MONTHS_SHOWN; n <= 0; n++) {
      const month = addMonths(last, n)
      if (month >= monthOf(period.from)) months.push({ month, times: times.get(month) ?? 0 })
    }
    return months
  }

  /** The last purchases, newest first. */
  private async last(
    sql: Sql,
    listId: string,
    keys: string[],
    period: Period,
    limit: number,
  ): Promise<PurchaseEntry[]> {
    const rows = await sql.query<{ name: string; quantity: string; day: string }>(
      `SELECT name, quantity, to_char(bought_on, 'YYYY-MM-DD') AS day FROM purchases
       WHERE list_id = $1 AND name_key = ANY($2::text[])
         AND bought_on BETWEEN $3::date AND $4::date
       ORDER BY bought_at DESC, id DESC
       LIMIT $5`,
      [listId, keys, period.from, period.to, limit],
    )
    return rows.map((row) => ({ name: row.name, quantity: row.quantity, boughtOn: row.day }))
  }
}
