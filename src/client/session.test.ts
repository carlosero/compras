import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '../shared/api'
import { useSession } from './session'
import { accountKey, rememberAccount, rememberedAccount, writeJson } from './storage'
import { jsonResponse, mockApi } from './test/fetch'

const ANA = { id: 'cuenta-de-ana', email: 'ana@example.com' }
const loggedIn: SessionInfo = { authenticated: true, user: ANA, signupOpen: true }
const anonymous: SessionInfo = { authenticated: false, user: null, signupOpen: true }
const noNetwork = () => Promise.reject(new TypeError('Failed to fetch'))

const initial = useSession.getState()

beforeEach(() => {
  useSession.setState(initial, true)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the session', () => {
  it('opens at once with the account kept on this device, and the server confirms it', async () => {
    rememberAccount(ANA)
    let answer = (_info: SessionInfo) => {}
    mockApi({
      'GET /api/auth/session': () =>
        new Promise((resolve) => {
          answer = (info) => resolve(jsonResponse(info))
        }),
    })
    const checking = useSession.getState().check()
    expect(useSession.getState()).toMatchObject({ status: 'authenticated', user: ANA })
    answer(loggedIn)
    await checking
    expect(useSession.getState()).toMatchObject({ status: 'authenticated', user: ANA })
  })

  it('stays open with the account kept when there is no network', async () => {
    rememberAccount(ANA)
    mockApi({ 'GET /api/auth/session': noNetwork })
    await useSession.getState().check()
    expect(useSession.getState()).toMatchObject({ status: 'authenticated', user: ANA })
  })

  it('asks to log in again when the session of the account kept ended', async () => {
    rememberAccount(ANA)
    mockApi({ 'GET /api/auth/session': () => jsonResponse(anonymous) })
    await useSession.getState().check()
    expect(useSession.getState()).toMatchObject({ status: 'expired', user: ANA })
  })

  it('stays ended however many requests find out', () => {
    useSession.setState({ status: 'authenticated', user: ANA })
    useSession.getState().expire()
    useSession.getState().expire()
    expect(useSession.getState()).toMatchObject({ status: 'expired', user: ANA })
  })

  it('says there is no connection when no account is kept here', async () => {
    mockApi({ 'GET /api/auth/session': noNetwork })
    await useSession.getState().check()
    expect(useSession.getState()).toMatchObject({ status: 'offline', user: null })
  })

  it('keeps the account that enters, and forgets it with its list on leaving, even offline', async () => {
    mockApi({
      'POST /api/auth/login': () => jsonResponse(loggedIn),
      'POST /api/auth/logout': noNetwork,
    })
    await useSession.getState().login(ANA.email, 'mi-clave-larga')
    expect(rememberedAccount()).toEqual(ANA)
    writeJson(localStorage, accountKey(ANA.id, 'outbox'), [])

    await expect(useSession.getState().logout()).rejects.toThrow()
    expect(useSession.getState()).toMatchObject({ status: 'anonymous', user: null })
    expect(rememberedAccount()).toBeNull()
    expect(localStorage.length).toBe(0)
  })
})
