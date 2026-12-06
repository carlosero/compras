import { registerSW } from 'virtual:pwa-register'
import { watchBadge } from './badge'
import { watchInstall } from './install'
import { usePwa } from './state'

/** An open app asks this often whether there is a new version… */
const UPDATE_EVERY_MS = 60 * 60 * 1000
/** …and also on coming back to it, if it did not ask in this long. */
const UPDATE_AGAIN_AFTER_MS = 5 * 60 * 1000

/**
 * Starts the installable app: the service worker (a new version waits until
 * «Actualizar»), the install offer and the badge. Without a service worker
 * (development, or a browser without them) only the rest works.
 */
export function startPwa(): void {
  watchInstall()
  watchBadge()

  const applyUpdate = registerSW({
    onNeedRefresh: () => usePwa.setState({ updateReady: true }),
    onRegisteredSW: (_url, registration) => {
      if (!registration) return
      let checkedAt = Date.now()
      const check = () => {
        if (registration.installing || !navigator.onLine) return
        checkedAt = Date.now()
        registration.update().catch(() => {})
      }
      setInterval(check, UPDATE_EVERY_MS)
      document.addEventListener('visibilitychange', () => {
        const due = Date.now() - checkedAt > UPDATE_AGAIN_AFTER_MS
        if (document.visibilityState === 'visible' && due) check()
      })
    },
  })
  usePwa.setState({ applyUpdate: () => applyUpdate(true) })
}
