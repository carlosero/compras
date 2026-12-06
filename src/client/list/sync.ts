import type { StoreApi } from 'zustand'
import { type ListState, useList } from './store'

/** How often the open list asks for changes made elsewhere, while it is in view. */
export const REFRESH_EVERY_MS = 15_000

type Sync = Pick<ListState, 'retry' | 'connectionLost' | 'connectionBack'>

/**
 * Keeps the open list in step with the server: what waits goes as soon as the
 * connection or the app comes back, the connection going is said at once, and
 * while the app is in view it asks every 15 s for what changed elsewhere
 * (Claude, another device), which also retries what waits. Returns how to stop.
 */
export function keepInSync(
  list: Pick<StoreApi<Sync>, 'getState'> = useList,
  win: Window = window,
  doc: Document = document,
): () => void {
  const visible = () => doc.visibilityState === 'visible'
  const retry = () => list.getState().retry()
  const back = () => list.getState().connectionBack()
  const lost = () => list.getState().connectionLost()
  const onVisibility = () => {
    if (visible()) retry()
  }
  const refresh = setInterval(() => {
    if (visible()) retry()
  }, REFRESH_EVERY_MS)

  win.addEventListener('online', back)
  win.addEventListener('offline', lost)
  doc.addEventListener('visibilitychange', onVisibility)
  if (win.navigator.onLine === false) lost()

  return () => {
    clearInterval(refresh)
    win.removeEventListener('online', back)
    win.removeEventListener('offline', lost)
    doc.removeEventListener('visibilitychange', onVisibility)
  }
}
