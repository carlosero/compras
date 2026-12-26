import { useCallback, useEffect, useRef, useState } from 'react'
import type { MonthHistoryResponse, ProductHistoryResponse } from '../../shared/purchases'
import { ApiError, historyApi } from '../api'
import { useList } from '../list/store'
import { useSession } from '../session'
import { type HistoryView, keyOf } from './view'

type Answer =
  | { kind: 'month'; history: MonthHistoryResponse }
  | { kind: 'product'; history: ProductHistoryResponse }

/** An answer, and how many times the list had sent all its changes when it was asked for. */
type Kept = Answer & { sent: number }

async function ask(view: HistoryView, signal: AbortSignal): Promise<Answer> {
  if (view.kind === 'month') {
    return { kind: 'month', history: await historyApi.month(view.month, { signal }) }
  }
  const query = view.kind === 'product' ? { name: view.name } : { search: view.search }
  return { kind: 'product', history: await historyApi.product(query, { signal }) }
}

/**
 * What the server says of a view. Every answer is kept while the screen is
 * open, under what it answers: going back shows it at once (and asks again),
 * and a late one never takes the place of another.
 */
export function useHistory(view: HistoryView) {
  const [answers, setAnswers] = useState<ReadonlyMap<string, Kept>>(new Map())
  const [lastSeen, setLastSeen] = useState<MonthHistoryResponse | null>(null)
  const [failed, setFailed] = useState<{ key: string; error: unknown } | null>(null)
  /** Goes up when the list has sent all that was waiting: the answers before it lack that. */
  const [sent, setSent] = useState(0)
  const expired = useSession((state) => state.status === 'expired')
  const stop = useRef(() => {})

  /** Asks again; what is on screen, an error included, stays until the answer comes. */
  const refresh = useCallback(() => {
    stop.current()
    const controller = new AbortController()
    const { signal } = controller
    stop.current = () => controller.abort()
    const key = keyOf(view)
    ask(view, signal).then(
      (answer) => {
        if (signal.aborted) return
        setFailed(null)
        setAnswers((kept) => new Map(kept).set(key, { ...answer, sent }))
      },
      (error: unknown) => {
        // Without a session the dialog asks to log in, and then it is asked again.
        if (signal.aborted || (error instanceof ApiError && error.status === 401)) return
        setFailed({ key, error })
      },
    )
  }, [view, sent])

  const load = useCallback(() => {
    setFailed(null)
    refresh()
  }, [refresh])

  // Also when `sent` goes up: something marked just before coming here, or
  // without signal, can reach the server while this is open.
  useEffect(() => {
    if (!expired) load()
    return () => stop.current()
  }, [expired, load])

  // The app or the signal is back. The list knows about the signal: from the
  // browser, which can also say nothing, and from its own requests (see sync.ts).
  useEffect(() => {
    const again = () => {
      if (useSession.getState().status === 'authenticated') refresh()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') again()
    }
    document.addEventListener('visibilitychange', onVisibility)
    const stopFollowing = useList.subscribe((state, previous) => {
      if (previous.queue.length > 0 && state.queue.length === 0) setSent((times) => times + 1)
      else if (previous.offline && !state.offline) again()
    })
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      stopFollowing()
    }
  }, [refresh])

  const key = keyOf(view)
  const failure = failed?.key === key ? failed.error : null
  const kept = answers.get(key)
  // From before the last changes were sent, it stays while the new one comes
  // (nothing jumps); not if it says that there is nothing, which may no longer
  // be true, nor if the new one does not come.
  const outdated = kept !== undefined && kept.sent !== sent
  const answer = outdated && (kept.history.times === 0 || failure !== null) ? undefined : kept
  const month = answer?.kind === 'month' ? answer.history : null
  if (month && month !== lastSeen) setLastSeen(month)
  return {
    /** The answer for this view, if it is a month. */
    month,
    /** The answer for this view, if it is a product or a search. */
    product: answer?.kind === 'product' ? answer.history : null,
    /** The last month that was on screen: it stays there while another one comes. */
    lastSeen,
    /** Why there is no answer. */
    error: answer ? null : failure,
    retry: load,
  }
}
