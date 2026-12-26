import { type CSSProperties, type ReactNode, useEffect, useRef } from 'react'
import { Link } from 'wouter'
import {
  addMonths,
  everyDaysLabel,
  type MonthHistoryResponse,
  monthLabel,
  type ProductTimes,
} from '../../shared/purchases'
import { sectionColor } from '../list/ItemRow'
import styles from '../routes/History.module.css'
import settings from '../routes/Settings.module.css'
import { BackIcon, ForwardIcon } from '../ui/icons'
import { dayText, monthInText, NOT_COUNTED, productsLabel, purchasesLabel } from './labels'
import { productHref } from './view'

/** The products shown until «Ver los N». */
const TOP = 10

/** How long a bar is, next to the longest one. Decorative: the number is in the text. */
export function barWidth(times: number, most: number): CSSProperties {
  return { width: `${(times / Math.max(1, most)) * 100}%` }
}

interface MonthNavProps {
  month: string
  /** How far the arrows go. Null while it is not known. */
  limits: Pick<MonthHistoryResponse, 'firstMonth' | 'currentMonth'> | null
  onChange: (month: string) => void
}

/** The month, between the arrows that go to the one before and the one after. */
export function MonthNav({ month, limits, onChange }: MonthNavProps) {
  const first = limits?.firstMonth
  const arrow = (label: string, to: string, allowed: boolean, icon: ReactNode) => (
    <button
      type="button"
      className={styles.arrow}
      aria-label={label}
      // Not `disabled`: at the last month, the arrow just used would lose the focus.
      aria-disabled={!allowed}
      onClick={() => {
        if (allowed) onChange(to)
      }}
    >
      {icon}
    </button>
  )
  return (
    <div className={styles.monthNav}>
      {arrow('Mes anterior', addMonths(month, -1), !!first && month > first, <BackIcon />)}
      <h2 className={styles.monthTitle}>{monthLabel(month)}</h2>
      {arrow(
        'Mes siguiente',
        addMonths(month, 1),
        !!limits && month < limits.currentMonth,
        <ForwardIcon />,
      )}
    </div>
  )
}

/** «cada 5 días», or when it was the last time if it is too soon for an average. */
function howOften(product: ProductTimes, { month, currentMonth }: MonthHistoryResponse): string {
  if (product.everyDays !== null) return everyDaysLabel(product.everyDays)
  const day = dayText(product.lastBoughtOn, month)
  // In a past month it is the last one of that month: there can be others after it.
  return month === currentMonth ? `última vez: ${day}` : `la última, el ${day}`
}

interface MonthHistoryProps {
  history: MonthHistoryResponse
  /** It is the month before, while the one asked for comes. */
  stale: boolean
  /** The list has changes to send, which can be purchases of this month. */
  waiting: boolean
  /** The month to come back to from a product; undefined is the current one. */
  backTo: string | undefined
  expanded: boolean
  onExpand: () => void
}

/** What was bought in a month, the most bought first. */
export function MonthHistory({
  history,
  stale,
  waiting,
  backTo,
  expanded,
  onExpand,
}: MonthHistoryProps) {
  const { month, products } = history
  const list = useRef<HTMLOListElement>(null)
  const justExpanded = useRef(false)

  // «Ver los N» goes away when used: the focus goes to the first row it brings.
  useEffect(() => {
    if (!expanded || !justExpanded.current) return
    justExpanded.current = false
    list.current?.children[TOP]?.querySelector('a')?.focus()
  }, [expanded])

  if (products.length === 0) {
    const nothing =
      month === history.currentMonth
        ? 'Todavía no hay compras este mes'
        : `No hay compras en ${monthInText(month)}`
    return <p className={styles.nothing}>{`${nothing}${waiting ? NOT_COUNTED : ''}.`}</p>
  }

  const most = products[0]?.times ?? 1
  const shown = expanded ? products : products.slice(0, TOP)
  return (
    <div className={styles.ranking} aria-busy={stale}>
      <p className={styles.summary}>
        {productsLabel(products.length)} · {purchasesLabel(history.times)}
      </p>
      <section className={settings.group} aria-labelledby="historial-ranking">
        <h3 id="historial-ranking" className={settings.groupTitle}>
          Lo que más compraste
        </h3>
        <div className={settings.card}>
          <ol ref={list} className={settings.rows}>
            {shown.map((product) => {
              const often = howOften(product, history)
              return (
                <li key={product.name} style={sectionColor(product.section)}>
                  <Link
                    href={productHref(product.name, backTo)}
                    className={styles.product}
                    data-product={product.name}
                  >
                    {/* Read as it is seen, «Leche 6 veces, cada 5 días»: the spaces keep it apart. */}
                    <span className={styles.productName}>{product.name}</span>{' '}
                    <span className={styles.track} aria-hidden="true">
                      <span className={styles.bar} style={barWidth(product.times, most)} />
                    </span>
                    <span className={styles.times}>
                      {/* The space, outside: inside what is hidden, «2veces» can be heard. */}
                      {product.times}{' '}
                      <span className="sr-only">{product.times === 1 ? 'vez' : 'veces'},</span>
                    </span>{' '}
                    <span className={styles.often}>{often}</span>
                  </Link>
                </li>
              )
            })}
          </ol>
          {shown.length < products.length ? (
            <button
              type="button"
              className={styles.all}
              onClick={() => {
                justExpanded.current = true
                onExpand()
              }}
            >
              Ver los {products.length}
            </button>
          ) : null}
        </div>
        {shown.some((product) => product.everyDays !== null) ? (
          <p className={settings.foot}>
            «Cada cuántos días» es el promedio de los últimos 12 meses hasta hoy.
          </p>
        ) : null}
      </section>
    </div>
  )
}
