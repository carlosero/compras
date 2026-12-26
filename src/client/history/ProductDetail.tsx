import { Link } from 'wouter'
import {
  everyDaysLabel,
  MIN_DAYS_FOR_AVERAGE,
  monthLabel,
  type ProductHistoryResponse,
} from '../../shared/purchases'
import { sectionLabel } from '../../shared/sections'
import { sectionColor } from '../list/ItemRow'
import listStyles from '../list/List.module.css'
import styles from '../routes/History.module.css'
import settings from '../routes/Settings.module.css'
import { dayText, productsLabel, timesLabel } from './labels'
import { barWidth } from './MonthHistory'
import { type HistoryView, productHref } from './view'

interface ProductDetailProps {
  view: Exclude<HistoryView, { kind: 'month' }>
  history: ProductHistoryResponse
}

/** One product, or all the ones a search found, added up. */
export function ProductDetail({ view, history }: ProductDetailProps) {
  const { products, times, everyDays, lastBoughtOn, months, today } = history
  const [first] = products
  if (!first) return <NotFound view={view} />

  const several = products.length > 1
  const together = several ? ', todos juntos' : ''
  const most = Math.max(...months.map((month) => month.times))
  // Numbered: the same thing can be bought twice on the same day.
  const purchases = [...history.purchases.entries()]
  // Several products can be from different sections: then the bars have no color of their own.
  return (
    <div style={several ? undefined : sectionColor(first.section)}>
      {several ? (
        <p className={styles.subtitle}>{productsLabel(products.length)} con esa búsqueda</p>
      ) : (
        <p className={styles.subtitle}>
          <span className={listStyles.dot} aria-hidden="true" />
          {view.kind === 'search' ? `${first.name} · ` : ''}
          {sectionLabel(first.section)}
        </p>
      )}

      <section className={settings.group} aria-labelledby="historial-total">
        <h2 id="historial-total" className={settings.groupTitle}>
          En total{together}
        </h2>
        <dl className={settings.card}>
          <div className={styles.fact}>
            <dt>Comprado</dt>
            <dd>{timesLabel(times)}</dd>
          </div>
          <div className={styles.fact}>
            <dt>Cada cuánto</dt>
            <dd className={everyDays === null ? styles.reason : undefined}>
              {everyDays === null
                ? `Sin promedio: hacen falta compras en ${MIN_DAYS_FOR_AVERAGE} días distintos de los últimos 12 meses.`
                : everyDaysLabel(everyDays)}
            </dd>
          </div>
          {lastBoughtOn ? (
            <div className={styles.fact}>
              <dt>Última vez</dt>
              <dd>{dayText(lastBoughtOn, today)}</dd>
            </div>
          ) : null}
        </dl>
        {several ? (
          <p className={settings.foot}>
            Estas cifras son de los {products.length} productos juntos. Toca uno para ver solo las
            suyas.
          </p>
        ) : null}
      </section>

      {several ? (
        <section className={settings.group} aria-labelledby="historial-nombres">
          <h2 id="historial-nombres" className={settings.groupTitle}>
            Uno por uno
          </h2>
          <div className={settings.card}>
            <ul className={settings.rows}>
              {products.map((product) => {
                const last = `última vez: ${dayText(product.lastBoughtOn, today)}`
                const often =
                  product.everyDays === null
                    ? last
                    : `${everyDaysLabel(product.everyDays)} · ${last}`
                return (
                  <li key={product.name} style={sectionColor(product.section)}>
                    <Link href={productHref(product.name, view.month)} className={styles.name}>
                      <span className={listStyles.dot} aria-hidden="true" />
                      <span className={settings.who}>
                        <span className={settings.name}>{product.name}</span>{' '}
                        <span className={settings.small}>
                          {often}
                          {/* A pause: «1 de diciembre 4 veces» is not understood by ear. */}
                          <span className="sr-only">,</span>
                        </span>
                      </span>{' '}
                      <span className={styles.amount}>{timesLabel(product.times)}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        </section>
      ) : null}

      {/* None if the first purchase is of a month still to come here (made far to the east). */}
      {months.length > 0 ? (
        <section className={settings.group} aria-labelledby="historial-meses">
          <h2 id="historial-meses" className={settings.groupTitle}>
            Veces por mes{together}
          </h2>
          <ul className={`${settings.card} ${styles.months}`}>
            {[...months].reverse().map(({ month, times: inMonth }) => (
              <li key={month} className={styles.month}>
                <span className={styles.monthName}>{monthLabel(month)}</span>{' '}
                <span className={styles.track} aria-hidden="true">
                  {inMonth > 0 ? (
                    <span className={styles.bar} style={barWidth(inMonth, most)} />
                  ) : null}
                </span>
                <span className={inMonth > 0 ? styles.times : `${styles.times} ${styles.none}`}>
                  {inMonth}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={settings.group} aria-labelledby="historial-compras">
        <h2 id="historial-compras" className={settings.groupTitle}>
          Cada compra
        </h2>
        <div className={settings.card}>
          <ul className={settings.rows}>
            {purchases.map(([number, purchase]) => (
              <li key={number} className={styles.purchase}>
                <span className={settings.who}>
                  <span>{dayText(purchase.boughtOn, today)}</span>{' '}
                  {several ? <span className={settings.small}>{purchase.name}</span> : null}
                </span>{' '}
                <span className={styles.quantity}>{purchase.quantity}</span>
              </li>
            ))}
          </ul>
        </div>
        {times > purchases.length ? (
          <p className={settings.foot}>
            Son las últimas {purchases.length} de {times} compras.
          </p>
        ) : null}
      </section>
    </div>
  )
}

function NotFound({ view }: Pick<ProductDetailProps, 'view'>) {
  return (
    <div className={listStyles.empty}>
      {view.kind === 'search' ? (
        <>
          <h2 className={`${listStyles.emptyTitle} ${styles.wrap}`}>
            No hay compras con «{view.search}»
          </h2>
          <p>Prueba con otra palabra del nombre, escrita entera.</p>
        </>
      ) : (
        <h2 className={`${listStyles.emptyTitle} ${styles.wrap}`}>
          No hay compras de «{view.name}»
        </h2>
      )}
    </div>
  )
}
