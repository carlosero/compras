import { type BeforeInstallPromptEvent, usePwa } from './state'

type InstallWindow = Pick<Window, 'addEventListener' | 'removeEventListener'> & {
  matchMedia?: Window['matchMedia']
  navigator: Navigator & { standalone?: boolean }
}

/**
 * Follows what the browser says about installing: whether the app already
 * runs installed, the offer to install it (Chrome and Edge) and the
 * installation itself. The browser keeps its own way of offering it too.
 */
export function watchInstall(win: InstallWindow = window): () => void {
  const standalone =
    win.matchMedia?.('(display-mode: standalone)').matches === true ||
    // iPhone, from the home screen.
    win.navigator.standalone === true
  usePwa.setState({ installed: standalone })

  const onOffer = (event: Event) =>
    usePwa.setState({ installOffer: event as BeforeInstallPromptEvent })
  const onInstalled = () => usePwa.setState({ installOffer: null, installed: true })
  win.addEventListener('beforeinstallprompt', onOffer)
  win.addEventListener('appinstalled', onInstalled)
  return () => {
    win.removeEventListener('beforeinstallprompt', onOffer)
    win.removeEventListener('appinstalled', onInstalled)
  }
}

/** Opens the browser's install dialog; true if the person installed the app. */
export async function install(): Promise<boolean> {
  const offer = usePwa.getState().installOffer
  if (!offer) return false
  // An offer opens the dialog only once.
  usePwa.setState({ installOffer: null })
  await offer.prompt()
  const { outcome } = await offer.userChoice
  return outcome === 'accepted'
}
