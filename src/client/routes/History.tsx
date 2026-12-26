import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Redirect, useLocation } from 'wouter'
import { monthLabel } from '../../shared/purchases'
import { ApiError } from '../api'
import {
  NOT_COUNTED,
  productsLabel,
  purchasesLabel,
  timesLabel,
  waitingText,
} from '../history/labels'
import { MonthHistory, MonthNav } from '../history/MonthHistory'
import { ProductDetail } from '../history/ProductDetail'
import { SearchForm } from '../history/SearchForm'
import { useHistory } from '../history/useHistory'
import { type HistoryView, keyOf, monthHref, parseView, searchHref } from '../history/view'
import listStyles from '../list/List.module.css'
import { useList } from '../list/store'
import { keepInSync } from '../list/sync'
import { useSession } from '../session'
import { Button } from '../ui/Button'
import { BackIcon } from '../ui/icons'
import { useDocumentTitle } from '../useDocumentTitle'
import { useRawSearch } from '../useRawSearch'
import styles from './History.module.css'
import settings from './Settings.module.css'

function titleOf(view: HistoryView): string {
  if (view.kind === 'month') return 'Historial'
  return view.kind === 'product' ? view.name : `«${view.search}»`
}

/** «Historial»: the most bought of each month, a product in detail and the search. */
export function History() {
  const query = useRawSearch()
  const view = useMemo(() => parseView(query), [query])
  const [, navigate] = useLocation()
  const account = useSession((state) => state.user?.id ?? null)
  const waiting = useList((state) => state.queue.length)
  const offline = useList((state) => state.offline)
  const backlog = useList((state) => state.backlog)

  // The list of the account, as in its own screen: what waits to be sent goes
  // from here too. Only one of the two is open, so only one follows it.
  useEffect(() => {
    useList.getState().open(account)
    return keepInSync()
  }, [account])

  const { month: answered, product, lastSeen, error, retry } = useHistory(view)
  /** The month shown whole: it stays so when coming back from a product. */
  const [expanded, setExpanded] = useState<string | null>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const content = useRef<HTMLDivElement>(null)

  useDocumentTitle(view.kind === 'month' ? 'Historial' : `${titleOf(view)} · Historial`)

  // Another view is another page, though this one stays: it starts at the top
  // with the focus on its title. Back in the month, on the row it left from.
  const before = useRef(view)
  useEffect(() => {
    const left = before.current
    before.current = view
    if (keyOf(left) === keyOf(view)) return
    if (view.kind === 'month') {
      // From one month to another, the focus stays on the arrow.
      if (left.kind === 'month') return
      const rows = content.current?.querySelectorAll<HTMLElement>('[data-product]') ?? []
      const row =
        left.kind === 'product'
          ? [...rows].find((element) => element.dataset.product === left.name)
          : undefined
      ;(row ?? title.current)?.focus()
    } else {
      window.scrollTo(0, 0)
      title.current?.focus({ preventScroll: true })
    }
  }, [view])

  /** The button used goes away: the focus goes to the title. */
  function askAgain() {
    title.current?.focus()
    useList.getState().retry()
    retry()
  }

  function search(text: string) {
    const href = searchHref(text, view.month)
    // The same search again would only repeat this page in the browser's history.
    if (view.kind === 'search' && view.search === text) askAgain()
    else navigate(href)
  }

  // A month where there cannot be anything: before the first purchase, or still to come.
  const outside =
    view.kind === 'month' &&
    view.month !== undefined &&
    answered !== null &&
    answered.firstMonth !== null &&
    (view.month < answered.firstMonth || view.month > answered.currentMonth)
  if (outside) return <Redirect to={monthHref()} replace />

  // While a month comes, the one that was on screen stays, so the page does not jump.
  const shown = answered ?? lastSeen
  // The answer says which month it is: with the app open, the current one changes.
  const month =
    view.kind === 'month' ? (answered?.month ?? view.month ?? shown?.currentMonth) : undefined
  // With something still to be sent, it is not known yet.
  const noHistory = answered !== null && answered.firstMonth === null && waiting === 0
  const notice = waitingText(waiting, offline)

  let announcement = ''
  if (noHistory) {
    announcement = 'Historial vacío'
  } else if (answered) {
    const { products, times } = answered
    const bought = `${productsLabel(products.length)} y ${purchasesLabel(times)}`
    const nothing = `sin compras${waiting > 0 ? NOT_COUNTED : ''}`
    announcement = `${monthLabel(answered.month)}: ${times > 0 ? bought : nothing}`
  } else if (product) {
    announcement = product.times > 0 ? `En total, ${timesLabel(product.times)}` : 'Sin resultados'
  }

  return (
    <main className={settings.page}>
      <nav className={settings.nav}>
        {view.kind === 'month' ? (
          <Link href="/" className={settings.back}>
            <BackIcon />
            Lista
          </Link>
        ) : (
          <Link href={monthHref(view.month)} className={settings.back}>
            <BackIcon />
            {view.month ? monthLabel(view.month) : 'Historial'}
          </Link>
        )}
      </nav>
      <h1 ref={title} tabIndex={-1} className={`${settings.title} ${styles.wrap}`}>
        {titleOf(view)}
      </h1>

      <div role="status" className={styles.waiting}>
        {notice ? (
          <p
            // Only on its way, it is usually gone before it needs to be said.
            className={
              offline || backlog ? listStyles.notice : `${listStyles.notice} ${styles.onItsWay}`
            }
          >
            <span className={listStyles.noticeDot} aria-hidden="true" />
            {notice}
          </p>
        ) : null}
      </div>

      {noHistory ? null : (
        <SearchForm
          // Another product or search starts it again; the months go by under it.
          key={view.kind === 'month' ? 'month' : keyOf(view)}
          initial={view.kind === 'search' ? view.search : ''}
          onSearch={search}
        />
      )}

      <div ref={content}>
        {noHistory ? (
          <div className={listStyles.empty}>
            <h2 className={listStyles.emptyTitle}>Todavía no hay historial</h2>
            <p>
              Lo que marques como comprado en la lista aparecerá aquí, con lo que más compras cada
              mes.
            </p>
          </div>
        ) : (
          <>
            {month ? (
              <MonthNav
                month={month}
                limits={shown}
                onChange={(to) => navigate(monthHref(to === shown?.currentMonth ? undefined : to))}
              />
            ) : null}
            {error ? (
              <Failure error={error} onRetry={askAgain} />
            ) : view.kind !== 'month' && product ? (
              <ProductDetail view={view} history={product} />
            ) : view.kind === 'month' && shown && (answered || shown.times > 0) ? (
              <MonthHistory
                history={shown}
                stale={!answered}
                waiting={waiting > 0}
                backTo={view.month}
                expanded={expanded === shown.month}
                onExpand={() => setExpanded(shown.month)}
              />
            ) : (
              <div className={listStyles.state}>
                <span className={listStyles.spinner} aria-hidden="true" />
                <span className="sr-only">Cargando el historial…</span>
              </div>
            )}
          </>
        )}
      </div>

      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </main>
  )
}

function Failure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const offline = error instanceof ApiError && error.code === 'network'
  return (
    <div className={listStyles.state}>
      <div role="alert">
        {offline ? (
          <>
            <p className={styles.failure}>Sin conexión</p>
            <p>El historial necesita señal. La lista sigue funcionando sin ella.</p>
          </>
        ) : (
          <p>No se pudo cargar el historial.</p>
        )}
      </div>
      <Button variant="primary" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
  )
}
