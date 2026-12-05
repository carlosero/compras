import { create } from 'zustand'
import type { SessionInfo, SessionUserInfo } from '../shared/api'
import { authApi } from './api'

/** `expired`: the session ended while using the app; the page stays and asks to log in again. */
export type SessionStatus = 'loading' | 'authenticated' | 'anonymous' | 'expired' | 'offline'

interface SessionState {
  status: SessionStatus
  /** The account; kept while `expired` so the dialog knows who to log back in. */
  user: SessionUserInfo | null
  signupOpen: boolean
  check: () => Promise<void>
  login: (email: string, password: string) => Promise<void>
  register: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  /** The server said 401 somewhere: forget the session. */
  expire: () => void
}

function fromInfo(info: SessionInfo): Pick<SessionState, 'status' | 'user' | 'signupOpen'> {
  return {
    status: info.authenticated ? 'authenticated' : 'anonymous',
    user: info.user,
    signupOpen: info.signupOpen,
  }
}

export const useSession = create<SessionState>()((set) => ({
  status: 'loading',
  user: null,
  signupOpen: true,

  check: async () => {
    try {
      set(fromInfo(await authApi.session()))
    } catch {
      set({ status: 'offline' })
    }
  },

  login: async (email, password) => {
    set(fromInfo(await authApi.login({ email, password })))
  },

  register: async (email, password) => {
    set(fromInfo(await authApi.register({ email, password })))
  },

  logout: async () => {
    try {
      await authApi.logout()
    } finally {
      set({ status: 'anonymous', user: null })
    }
  },

  expire: () =>
    set((state) => ({ status: state.status === 'authenticated' ? 'expired' : 'anonymous' })),
}))

const PUBLIC_ONLY = ['/entrar', '/registro']

/** Only own paths are valid places to go back to after logging in. */
export function safeReturnPath(value: string | null): string {
  if (
    !value?.startsWith('/') ||
    value.startsWith('//') ||
    value.startsWith('/\\') ||
    PUBLIC_ONLY.some((path) => value === path || value.startsWith(`${path}?`))
  ) {
    return '/'
  }
  return value
}
