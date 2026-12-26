// The history of purchases: what its queries answer, for the MCP and the
// screen, and the dates they work with. A day is «2026-11-30» and a month
// «2026-11», already in the time zone of the list: here there are no time
// zones, and all the arithmetic is in UTC or with integers.

import { ITEM_NAME_MAX } from './item'
import type { SectionId } from './sections'
import { collapse, itemKey } from './text'
import { z } from './zod'

const MONTH_MESSAGE = 'El mes no es válido: escríbelo como AAAA-MM, entre 2000 y 2100.'
const DAY_MESSAGE = 'El día no es válido: escríbelo como AAAA-MM-DD, entre 2000 y 2100.'

const MONTH_PATTERN = /^(?:20\d{2}|2100)-(?:0[1-9]|1[0-2])$/
const DAY_PATTERN = /^(?:20\d{2}|2100)-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/

/** A month that exists, from 2000 to 2100: «2026-11». */
export const monthSchema = z.string(MONTH_MESSAGE).regex(MONTH_PATTERN, MONTH_MESSAGE)

/** A day that exists, from 2000 to 2100: «2026-11-30». */
export const daySchema = z
  .string(DAY_MESSAGE)
  .regex(DAY_PATTERN, { error: DAY_MESSAGE, abort: true })
  // The pattern lets «2026-02-30» through.
  .refine((day) => day <= periodOf(monthOf(day)).to, DAY_MESSAGE)

/** Both days included. */
export interface Period {
  from: string
  to: string
}

/** What was bought in a period of one product: names with the same itemKey are one. */
export interface ProductTimes {
  /** As it was written the last time in the period. */
  name: string
  section: SectionId
  times: number
  lastBoughtOn: string
  /** Of the last 12 months until today, whatever the period (see everyDays). */
  everyDays: number | null
}

export interface PeriodSummary extends Period {
  /** Purchases in the period; the products are `products.length`. */
  times: number
  /** The most bought first; with the same times, the one bought last. */
  products: ProductTimes[]
}

export interface PurchaseEntry {
  name: string
  /** Free text; empty when there is none. */
  quantity: string
  boughtOn: string
}

export interface ProductHistory {
  /** The names added up, the most bought first. Empty: nothing matches. */
  products: ProductTimes[]
  /** All its purchases (in the period asked for, if any). */
  times: number
  /** Of the last 12 months until today, whatever the period (see everyDays). */
  everyDays: number | null
  lastBoughtOn: string | null
  /** Oldest first, months without purchases included with 0. */
  months: { month: string; times: number }[]
  /** The last ones, newest first; `times` says how many there are in all. */
  purchases: PurchaseEntry[]
}

/** The purchases that the detail of a product brings, at most. */
export const MAX_PRODUCT_PURCHASES = 200

/** GET /api/purchases */
export interface MonthHistoryResponse extends PeriodSummary {
  /** The one answered. */
  month: string
  /** The one of today, in the time zone of the list. */
  currentMonth: string
  /** The one of the first purchase; null: there is no history yet. */
  firstMonth: string | null
}

/** GET /api/purchases/product */
export interface ProductHistoryResponse extends ProductHistory {
  /** In the time zone of the list. */
  today: string
}

/** The query of GET /api/purchases; without a month, the current one. */
export const monthQuerySchema = z.object({ month: monthSchema.optional() })

const ONE_QUERY_MESSAGE =
  'Indica un producto con «name» o un texto con «search», solo uno de los dos.'

// As long as the name of an item, so every product can be asked for.
const productTextSchema = z
  .string('El texto no es válido.')
  .transform(collapse)
  .pipe(
    z
      .string()
      .max(ITEM_NAME_MAX, `El texto puede tener como mucho ${ITEM_NAME_MAX} caracteres.`)
      .refine((text) => itemKey(text).length > 0, 'El texto necesita alguna letra o número.'),
  )

/**
 * The query of GET /api/purchases/product: one product by its name, or all
 * the ones that have the words of a text. What comes out has only one of them.
 */
export const productQuerySchema = z
  .object({ name: productTextSchema.optional(), search: productTextSchema.optional() })
  .transform(({ name, search }, ctx): { name: string } | { search: string } => {
    if (name !== undefined && search === undefined) return { name }
    if (search !== undefined && name === undefined) return { search }
    ctx.issues.push({ code: 'custom', message: ONE_QUERY_MESSAGE, input: { name, search } })
    return z.NEVER
  })

const pad = (value: number, length: number) => String(value).padStart(length, '0')

/** The month of a day: «2026-11-30» → «2026-11». */
export function monthOf(day: string): string {
  return day.slice(0, 7)
}

/** The month that is `n` months later, or earlier if `n` is negative. */
export function addMonths(month: string, n: number): string {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n
  return `${pad(Math.floor(total / 12), 4)}-${pad((total % 12) + 1, 2)}`
}

/** A whole month, from the 1st to its last day. */
export function periodOf(month: string): Period {
  // Day 0 of the next month is the last one of this month.
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
  return { from: `${month}-01`, to: `${month}-${pad(last.getUTCDate(), 2)}` }
}

/** The same day a year before; February 29 becomes the 28th. */
export function yearBefore(day: string): string {
  const month = addMonths(monthOf(day), -12)
  const same = `${month}-${day.slice(8)}`
  const { to } = periodOf(month)
  return same < to ? same : to
}

// By hand and not with Intl, so that Node and every browser write the same.
const MONTH_NAMES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
]

function monthName(month: string): string {
  return MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? ''
}

/** «2026-11» → «Noviembre 2026». */
export function monthLabel(month: string): string {
  const name = monthName(month)
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${month.slice(0, 4)}`
}

/** «2026-11-30» → «30 de noviembre de 2026». */
export function dayLabel(day: string): string {
  return `${Number(day.slice(8))} de ${monthName(day)} de ${day.slice(0, 4)}`
}

/** With fewer different days, an average says nothing yet. */
export const MIN_DAYS_FOR_AVERAGE = 3

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * How often something is bought: the average number of days between one day
 * with purchases and the next, rounded. `days` counts the different days from
 * `first` to `last` (two purchases on the same day are one); null when there
 * are fewer than MIN_DAYS_FOR_AVERAGE.
 */
export function everyDays(days: number, first: string, last: string): number | null {
  if (days < MIN_DAYS_FOR_AVERAGE) return null
  // A date without a time is read in UTC, where every day lasts the same.
  return Math.round((Date.parse(last) - Date.parse(first)) / DAY_MS / (days - 1))
}

/** «cada día», «cada 5 días». */
export function everyDaysLabel(n: number): string {
  return n === 1 ? 'cada día' : `cada ${n} días`
}
