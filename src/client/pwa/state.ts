import { create } from 'zustand'

/** The install offer of Chrome and Edge: not a standard, so not in lib.dom. */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export interface PwaState {
  /** A new version is waiting: «Nueva versión · Actualizar». */
  updateReady: boolean
  /** Puts the new version in and reloads the page. */
  applyUpdate: () => Promise<void>
  /** The browser offers to install the app (the event that opens its dialog). */
  installOffer: BeforeInstallPromptEvent | null
  /** Running as the installed app, or installed from this page. */
  installed: boolean
}

/** What the installable app knows: set by `startPwa` and read by the screens. */
export const usePwa = create<PwaState>()(() => ({
  updateReady: false,
  applyUpdate: async () => {},
  installOffer: null,
  installed: false,
}))
