import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'
import type { SessionInfo } from '../shared/api'
import type { Item } from '../shared/item'
import type { MonthHistoryResponse } from '../shared/purchases'
import { App } from './App'
import type { ListOp } from './list/ops'
import { useList } from './list/store'
import { safeReturnPath, useSession } from './session'
import { accountKey, rememberAccount, writeJson } from './storage'
import { type Handler, jsonResponse, mockApi } from './test/fetch'
import { fakeListServer } from './test/listServer'
import { dismissToast } from './ui/toast'

const EMAIL = 'ana@example.com'
const anonymous: SessionInfo = { authenticated: false, user: null, signupOpen: true }
const ACCOUNT = 'cuenta-de-ana'
const loggedIn: SessionInfo = {
  authenticated: true,
  user: { id: ACCOUNT, email: EMAIL },
  signupOpen: true,
}
const noPurchases: MonthHistoryResponse = {
  month: '2026-12',
  currentMonth: '2026-12',
  firstMonth: null,
  from: '2026-12-01',
  to: '2026-12-31',
  times: 0,
  products: [],
}
const unauthorized = () =>
  jsonResponse({ error: 'Necesitas entrar de nuevo.', code: 'unauthorized' }, 401)

/** The list screen is there, with the list of the account. */
const findList = () => screen.findByLabelText('Añadir a la lista')

function renderAt(path: string) {
  const location = memoryLocation({ path, record: true })
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <App />
    </Router>,
  )
  return location
}

beforeEach(() => {
  useSession.setState({ status: 'loading', user: null, signupOpen: true })
  useList.getState().reset()
  dismissToast()
})

afterEach(() => {
  useList.getState().reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('session guard', () => {
  it('sends visitors without a session to «Entrar», remembering the page', async () => {
    mockApi({ 'GET /api/auth/session': () => jsonResponse(anonymous) })
    const location = renderAt('/ajustes')
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument()
    expect(screen.getByLabelText('Contraseña')).toBeInTheDocument()
    expect(location.history.at(-1)).toBe('/entrar?next=%2Fajustes')
    expect(document.title).toBe('Entrar · Compras')
  })

  it('logs in with email and password and goes back to the page', async () => {
    const { calls } = mockApi({
      'GET /api/auth/session': () => jsonResponse(anonymous),
      'POST /api/auth/login': () => jsonResponse(loggedIn),
      ...fakeListServer().routes,
    })
    const location = renderAt('/entrar')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'mi-clave-larga{Enter}')
    expect(await findList()).toBeInTheDocument()
    expect(calls.find((c) => c.key === 'POST /api/auth/login')?.body).toEqual({
      email: EMAIL,
      password: 'mi-clave-larga',
    })
    expect(location.history.at(-1)).toBe('/')
  })

  it('goes back only to own pages after logging in', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse(anonymous),
      'POST /api/auth/login': () => jsonResponse(loggedIn),
      ...fakeListServer().routes,
    })
    const location = renderAt('/entrar?next=https%3A%2F%2Fevil.example')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'mi-clave-larga{Enter}')
    await findList()
    expect(location.history.at(-1)).toBe('/')
  })

  it('shows the same kind message for a wrong email or password', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse(anonymous),
      'POST /api/auth/login': () =>
        jsonResponse(
          { error: 'El correo o la contraseña no son correctos.', code: 'wrong_credentials' },
          401,
        ),
    })
    renderAt('/entrar')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'mala{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El correo o la contraseña no son correctos. Vuelve a probar.',
    )
  })

  it('asks to wait after too many attempts', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse(anonymous),
      'POST /api/auth/login': () =>
        jsonResponse(
          { error: 'Demasiados intentos.', code: 'too_many_attempts', retryAfterSeconds: 600 },
          429,
        ),
    })
    renderAt('/entrar')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'mala{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Espera 10 minutos')
  })

  it('logs out with «Salir» in the menu, and forgets the list', async () => {
    const server = fakeListServer()
    const { calls } = mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      ...server.routes,
    })
    renderAt('/')
    await userEvent.type(await findList(), 'pan{Enter}')
    await vi.waitFor(() => expect(server.state.items).toHaveLength(1))
    await userEvent.click(screen.getByRole('button', { name: 'Menú' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Salir' }))
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument()
    expect(calls.map((c) => c.key)).toContain('POST /api/auth/logout')
    expect(useList.getState()).toMatchObject({ status: 'idle', items: [] })
  })

  it('shows the account in «Ajustes», which also logs out', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      ...fakeListServer().routes,
    })
    const location = renderAt('/ajustes')
    expect(await screen.findByRole('heading', { name: 'Ajustes' })).toBeInTheDocument()
    expect(document.title).toBe('Ajustes · Compras')
    expect(screen.getByText(EMAIL)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('link', { name: 'Lista' }))
    expect(await findList()).toBeInTheDocument()
    expect(location.history.at(-1)).toBe('/')

    location.navigate('/ajustes')
    await userEvent.click(await screen.findByRole('button', { name: 'Salir' }))
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument()
  })

  it('opens «Historial» at its address, and goes back to the list', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'GET /api/purchases': () => jsonResponse(noPurchases),
      ...fakeListServer().routes,
    })
    const location = renderAt('/historial')
    expect(await screen.findByRole('heading', { name: 'Historial' })).toBeInTheDocument()
    expect(document.title).toBe('Historial · Compras')

    await userEvent.click(screen.getByRole('link', { name: 'Lista' }))
    expect(await findList()).toBeInTheDocument()
    expect(location.history.at(-1)).toBe('/')
  })

  it('says when the server cannot be reached, and retries', async () => {
    let online = false
    mockApi({
      'GET /api/auth/session': () => {
        if (!online) throw new TypeError('Failed to fetch')
        return jsonResponse(anonymous)
      },
    })
    renderAt('/')
    expect(await screen.findByRole('heading', { name: 'Sin conexión' })).toBeInTheDocument()
    online = true
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument()
  })
})

describe('«Conectar» without a session', () => {
  it('logs in first and comes back with the whole request', async () => {
    // «%25» and «+» must survive the round trip unchanged (decoded only once).
    const query =
      'response_type=code&client_id=cliente-1&redirect_uri=https%3A%2F%2Fclaude.example%2Fcb&state=a%2541+b%2Bc'
    const { calls } = mockApi({
      'GET /api/auth/session': () => jsonResponse(anonymous),
      'POST /api/auth/login': () => jsonResponse(loggedIn),
      'GET /api/oauth/client': () =>
        jsonResponse({ clientName: 'Claude', redirectHost: 'claude.example' }),
    })
    const location = renderAt(`/conectar?${query}`)
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    expect(location.history.at(-1)).toBe(`/entrar?next=${encodeURIComponent(`/conectar?${query}`)}`)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'mi-clave-larga{Enter}')
    expect(
      await screen.findByRole('heading', { name: '«Claude» quiere usar tu lista de compras' }),
    ).toBeInTheDocument()
    expect(location.history.at(-1)).toBe(`/conectar?${query}`)
    expect(screen.getByText(new RegExp(`Entraste como ${EMAIL}`))).toBeInTheDocument()
    expect(calls.map((c) => c.key)).toContain('GET /api/oauth/client')
  })
})

describe('«Crear cuenta»', () => {
  it('is linked from «Entrar», keeping where to go back', async () => {
    mockApi({ 'GET /api/auth/session': () => jsonResponse(anonymous) })
    const location = renderAt('/entrar?next=%2Fajustes')
    await userEvent.click(await screen.findByRole('link', { name: 'Crear cuenta' }))
    expect(await screen.findByRole('heading', { name: 'Crear cuenta' })).toBeInTheDocument()
    expect(location.history.at(-1)).toBe('/registro?next=%2Fajustes')
  })

  it('warns that the password cannot be recovered', async () => {
    mockApi({ 'GET /api/auth/session': () => jsonResponse(anonymous) })
    renderAt('/registro')
    expect(await screen.findByLabelText('Contraseña')).toHaveAccessibleDescription(
      'Al menos 10 caracteres. No hay forma de recuperarla: guárdala bien.',
    )
  })

  it('checks the fields before sending anything', async () => {
    const { calls } = mockApi({ 'GET /api/auth/session': () => jsonResponse(anonymous) })
    renderAt('/registro')
    await userEvent.type(await screen.findByLabelText('Correo'), 'ana@')
    await userEvent.type(screen.getByLabelText('Contraseña'), 'corta')
    await userEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }))
    expect(await screen.findByText(/no parece válido/)).toBeInTheDocument()
    expect(screen.getByText('La contraseña necesita al menos 10 caracteres.')).toBeInTheDocument()

    await userEvent.clear(screen.getByLabelText('Correo'))
    await userEvent.type(screen.getByLabelText('Correo'), EMAIL)
    await userEvent.clear(screen.getByLabelText('Contraseña'))
    await userEvent.type(screen.getByLabelText('Contraseña'), 'una-clave-larga')
    await userEvent.type(screen.getByLabelText('Repite la contraseña'), 'otra-clave-larga')
    await userEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }))
    expect(await screen.findByText('Las dos contraseñas no coinciden.')).toBeInTheDocument()
    expect(calls.map((c) => c.key)).not.toContain('POST /api/auth/register')
  })

  it('creates the account and goes straight in', async () => {
    const { calls } = mockApi({
      'GET /api/auth/session': () => jsonResponse(anonymous),
      'POST /api/auth/register': () => jsonResponse(loggedIn, 201),
      ...fakeListServer().routes,
    })
    const location = renderAt('/registro')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'una-clave-larga')
    await userEvent.type(screen.getByLabelText('Repite la contraseña'), 'una-clave-larga{Enter}')
    expect(await screen.findByRole('heading', { name: 'Tu lista está vacía' })).toBeInTheDocument()
    expect(calls.find((c) => c.key === 'POST /api/auth/register')?.body).toEqual({
      email: EMAIL,
      password: 'una-clave-larga',
    })
    expect(location.history.at(-1)).toBe('/')
  })

  it('says so when the email already has an account', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse(anonymous),
      'POST /api/auth/register': () =>
        jsonResponse(
          {
            error: 'Ya hay una cuenta con ese correo. Si es tuya, entra con tu contraseña.',
            code: 'email_taken',
          },
          409,
        ),
    })
    renderAt('/registro')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'una-clave-larga')
    await userEvent.type(screen.getByLabelText('Repite la contraseña'), 'una-clave-larga{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Ya hay una cuenta con ese correo.')
  })

  it('is closed when the server says so, and «Entrar» does not offer it', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse({ ...anonymous, signupOpen: false }),
    })
    renderAt('/registro')
    expect(await screen.findByText(/no se pueden crear cuentas nuevas/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Correo')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: 'Entrar' }))
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Crear cuenta' })).not.toBeInTheDocument()
  })
})

describe('safeReturnPath', () => {
  it('only allows own paths that are not the login pages', () => {
    expect(safeReturnPath('/ajustes')).toBe('/ajustes')
    expect(safeReturnPath('/conectar?client_id=x')).toBe('/conectar?client_id=x')
    expect(safeReturnPath(null)).toBe('/')
    expect(safeReturnPath('https://evil.example')).toBe('/')
    expect(safeReturnPath('//evil.example')).toBe('/')
    expect(safeReturnPath('/\\evil.example')).toBe('/')
    expect(safeReturnPath('/entrar')).toBe('/')
    expect(safeReturnPath('/registro?next=%2F')).toBe('/')
  })
})

describe('expired session', () => {
  it('keeps the page and asks only for the password of the same account', async () => {
    const server = fakeListServer()
    let ended = false
    const { calls } = mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'POST /api/auth/login': () => {
        ended = false
        return jsonResponse(loggedIn)
      },
      ...server.routes,
      'POST /api/items': (init, url) =>
        ended ? unauthorized() : (server.routes['POST /api/items'] as Handler)(init, url),
    })
    renderAt('/')
    await findList()
    ended = true
    await userEvent.type(screen.getByLabelText('Añadir a la lista'), 'pan{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Tu sesión terminó' })
    // The page stays behind, with what was pending.
    expect(screen.getByRole('checkbox', { name: 'Pan', hidden: true })).toBeInTheDocument()
    expect(server.state.items).toEqual([])
    expect(within(dialog).getByText(EMAIL)).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Correo')).not.toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Contraseña'), 'mi-clave-larga{Enter}')
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Tu sesión terminó' })).not.toBeInTheDocument(),
    )
    expect(calls.find((c) => c.key === 'POST /api/auth/login')?.body).toEqual({
      email: EMAIL,
      password: 'mi-clave-larga',
    })
    // Back in: what was pending goes now.
    await vi.waitFor(() => expect(server.state.items.map((i) => i.name)).toEqual(['Pan']))
  })

  it('asks for the history again after logging in', async () => {
    let ended = true
    mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'POST /api/auth/login': () => {
        ended = false
        return jsonResponse(loggedIn)
      },
      ...fakeListServer().routes,
      'GET /api/purchases': () => (ended ? unauthorized() : jsonResponse(noPurchases)),
    })
    renderAt('/historial')
    const dialog = await screen.findByRole('dialog', { name: 'Tu sesión terminó' })
    // The dialog says it: behind it there is no error to retry.
    expect(screen.queryByRole('alert', { hidden: true })).not.toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Contraseña'), 'mi-clave-larga{Enter}')
    expect(
      await screen.findByRole('heading', { name: 'Todavía no hay historial' }),
    ).toBeInTheDocument()
  })

  it('can switch to another account instead', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'GET /api/list': unauthorized,
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    })
    renderAt('/')
    const dialog = await screen.findByRole('dialog', { name: 'Tu sesión terminó' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Entrar con otra cuenta' }))
    expect(await screen.findByLabelText('Correo')).toHaveValue('')
  })
})

describe('in the store without a network', () => {
  const T0 = '2026-12-05T12:00:00.000Z'
  const noNetwork: Handler = () => Promise.reject(new TypeError('Failed to fetch'))

  /** What this device kept from the last visit: the account, its list and a change waiting. */
  function keptOnDevice() {
    rememberAccount({ id: ACCOUNT, email: EMAIL })
    const leche = {
      id: 'leche',
      name: 'Leche',
      quantity: '',
      section: 'dairy',
      boughtAt: null,
      createdAt: T0,
      updatedAt: T0,
    }
    writeJson(localStorage, accountKey(ACCOUNT, 'list'), {
      base: { revision: 1, items: [leche] },
      products: [],
    })
    writeJson(localStorage, accountKey(ACCOUNT, 'outbox'), [
      {
        seq: 1,
        op: { kind: 'add', at: T0, entries: [{ id: 'pan', name: 'Pan', guess: 'aisles' }] },
      },
    ])
  }

  it('opens with the account and the list kept on this device, and says so', async () => {
    keptOnDevice()
    mockApi({
      'GET /api/auth/session': noNetwork,
      'GET /api/list': noNetwork,
      'GET /api/products': noNetwork,
      'POST /api/items': noNetwork,
    })
    renderAt('/')
    expect(await screen.findByRole('checkbox', { name: 'Leche' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Pan' })).toBeInTheDocument()
    expect(await screen.findByText('Sin conexión · 1 cambio por enviar')).toBeInTheDocument()
  })

  it('asks to log in again over that list when the session ended, then sends what waited', async () => {
    keptOnDevice()
    const server = fakeListServer()
    let ended = true
    mockApi({
      'GET /api/auth/session': () => jsonResponse(anonymous),
      'POST /api/auth/login': () => {
        ended = false
        return jsonResponse(loggedIn)
      },
      ...server.routes,
      'GET /api/list': (init, url) =>
        ended ? unauthorized() : (server.routes['GET /api/list'] as Handler)(init, url),
      'POST /api/items': (init, url) =>
        ended ? unauthorized() : (server.routes['POST /api/items'] as Handler)(init, url),
    })
    renderAt('/')
    const dialog = await screen.findByRole('dialog', { name: 'Tu sesión terminó' })
    expect(screen.getByRole('checkbox', { name: 'Pan', hidden: true })).toBeInTheDocument()
    expect(within(dialog).getByText(EMAIL)).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Contraseña'), 'mi-clave-larga{Enter}')
    await vi.waitFor(() => expect(server.state.items.map((i) => i.name)).toEqual(['Pan']))
  })

  it('logging out leaves nothing of the account on this device', async () => {
    keptOnDevice()
    mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
      ...fakeListServer().routes,
    })
    renderAt('/')
    await findList()
    await userEvent.click(screen.getByRole('button', { name: 'Menú' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Salir' }))
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument()
    expect(Object.keys(localStorage)).toEqual([])
  })
})

describe('the history and what waits in the list', () => {
  const T0 = '2026-12-05T12:00:00.000Z'
  const item = (id: string, name: string): Item => ({
    id,
    name,
    quantity: '',
    section: 'aisles',
    boughtAt: null,
    createdAt: T0,
    updatedAt: T0,
  })
  const bought = (id: string): ListOp => ({
    kind: 'update',
    at: T0,
    id,
    patch: { bought: true },
  })

  /** The list of the account on this device and, waiting to be sent, `ops`. */
  function keptOnDevice(items: Item[], ops: ListOp[]) {
    rememberAccount({ id: ACCOUNT, email: EMAIL })
    writeJson(localStorage, accountKey(ACCOUNT, 'list'), {
      base: { revision: 0, items },
      products: [],
    })
    writeJson(
      localStorage,
      accountKey(ACCOUNT, 'outbox'),
      ops.map((op, i) => ({ seq: i + 1, op })),
    )
  }
  const outbox = (): unknown =>
    JSON.parse(localStorage.getItem(accountKey(ACCOUNT, 'outbox')) ?? 'null')

  /**
   * Leche and Pan, and a history made of what is bought in the list. Without
   * signal nothing arrives; `hold` keeps the marks on their way until told.
   */
  function setup({ down = false } = {}) {
    const server = fakeListServer([item('leche', 'Leche'), item('pan', 'Pan')])
    const signal = { down }
    let free: Promise<void> | undefined
    /** The marks that arrived, in order. */
    const marks: string[] = []
    const history = (): MonthHistoryResponse => {
      const products = server.state.items.flatMap(({ name, section, boughtAt }) =>
        boughtAt
          ? [{ name, section, times: 1, lastBoughtOn: boughtAt.slice(0, 10), everyDays: null }]
          : [],
      )
      const { length } = products
      return { ...noPurchases, firstMonth: length ? '2026-12' : null, times: length, products }
    }
    const routes: Record<string, Handler> = {
      ...server.routes,
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'GET /api/purchases': () => jsonResponse(history()),
      'PATCH /api/items/:id': async (init, url) => {
        marks.push(url.split('/').at(-1) ?? '')
        await free
        return (server.routes['PATCH /api/items/:id'] as Handler)(init, url)
      },
    }
    for (const [key, handler] of Object.entries(routes)) {
      routes[key] = (init, url) => {
        if (signal.down) throw new TypeError('Failed to fetch')
        return handler(init, url)
      }
    }
    mockApi(routes)
    const hold = () => {
      let release = () => {}
      free = new Promise((resolve) => {
        release = resolve
      })
      return () => act(async () => release())
    }
    /** What the browser says of the network, and what really happens with it. */
    const network = (state: 'online' | 'offline') => {
      signal.down = state === 'offline'
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(state === 'online')
      act(() => {
        window.dispatchEvent(new Event(state))
      })
    }
    const boughtThere = () =>
      server.state.items.filter(({ boughtAt }) => boughtAt).map(({ name }) => name)
    return { marks, signal, hold, network, boughtThere }
  }

  /** Everything that was on the page at some moment, not only what is there now. */
  function watchPage() {
    const seen: string[] = []
    const observer = new MutationObserver(() => seen.push(document.body.textContent ?? ''))
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    return seen
  }

  const openHistory = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Menú' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Historial' }))
    await screen.findByRole('heading', { name: 'Historial', level: 1 })
  }
  const openList = async () => {
    await userEvent.click(screen.getByRole('link', { name: 'Lista' }))
    await findList()
  }
  const inHistory = (name: string) =>
    screen.findByRole('link', { name: new RegExp(`^${name} 1 vez`) })
  const findRetry = () => screen.findByRole('button', { name: 'Reintentar' })

  it('opened straight in the history, sends what waited from another visit and then has it', async () => {
    keptOnDevice([item('leche', 'Leche'), item('pan', 'Pan')], [bought('pan'), bought('leche')])
    const { marks, hold, boughtThere } = setup()
    const release = hold()
    const seen = watchPage()
    renderAt('/historial')
    expect(await screen.findByText('Enviando…')).toBeInTheDocument()
    // The history already answered that it has nothing: that is not all there is.
    expect(
      await screen.findByText(
        'Todavía no hay compras este mes, sin contar lo que falta por enviar.',
      ),
    ).toBeInTheDocument()
    await vi.waitFor(() => expect(marks).toEqual(['pan']))

    await release()
    expect(await inHistory('Pan')).toBeInTheDocument()
    expect(await inHistory('Leche')).toBeInTheDocument()
    expect(screen.queryByText('Enviando…')).not.toBeInTheDocument()
    // Each one once, in the order they were made, and the device forgets them.
    expect(marks).toEqual(['pan', 'leche'])
    expect(boughtThere()).toEqual(['Leche', 'Pan'])
    expect(outbox()).toEqual([])
    expect(seen.filter((text) => text.includes('Todavía no hay historial'))).toEqual([])
  })

  it('goes from the list to the history and back with changes half sent, each one sent once', async () => {
    const { marks, hold, boughtThere } = setup()
    const release = hold()
    renderAt('/')
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Pan' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Leche' }))
    await openHistory()
    expect(await screen.findByText('Enviando…')).toBeInTheDocument()
    await openList()
    await openHistory()
    // The first one is still on its way, and the other waits behind it.
    expect(marks).toEqual(['pan'])
    expect(outbox()).toMatchObject([{ op: { id: 'pan' } }, { op: { id: 'leche' } }])

    // Only one of the two screens follows the connection and the app.
    const { connectionBack } = useList.getState()
    const back = vi.fn(connectionBack)
    useList.setState({ connectionBack: back })
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    useList.setState({ connectionBack })
    expect(back).toHaveBeenCalledTimes(1)
    expect(marks).toEqual(['pan'])

    await release()
    expect(await inHistory('Leche')).toBeInTheDocument()
    expect(await inHistory('Pan')).toBeInTheDocument()
    expect(marks).toEqual(['pan', 'leche'])
    expect(boughtThere()).toEqual(['Leche', 'Pan'])
    expect(outbox()).toEqual([])

    await openList()
    expect(screen.getByRole('button', { name: 'Comprado · 2' })).toBeInTheDocument()
    expect(marks).toEqual(['pan', 'leche'])
  })

  it('says what was marked without signal, and sends it and shows it when the signal is back', async () => {
    const { marks, network, boughtThere } = setup()
    renderAt('/')
    await screen.findByRole('checkbox', { name: 'Pan' })
    network('offline')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Pan' }))
    await openHistory()
    expect(await screen.findByText('Sin conexión · 1 cambio por enviar')).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent('El historial necesita señal.')
    // Back to the list for another one: nothing of the first is lost.
    await openList()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Leche' }))
    await openHistory()
    expect(await screen.findByText('Sin conexión · 2 cambios por enviar')).toBeInTheDocument()
    expect(outbox()).toMatchObject([{ op: { id: 'pan' } }, { op: { id: 'leche' } }])
    expect(marks).toEqual([])

    network('online')
    expect(await inHistory('Leche')).toBeInTheDocument()
    expect(await inHistory('Pan')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/por enviar|Enviando/)).not.toBeInTheDocument()
    expect(marks).toEqual(['pan', 'leche'])
    expect(boughtThere()).toEqual(['Leche', 'Pan'])
    expect(outbox()).toEqual([])
  })

  it('«Reintentar» sends what waits too, though the browser does not say the signal is back', async () => {
    keptOnDevice([item('leche', 'Leche'), item('pan', 'Pan')], [bought('pan')])
    const { marks, signal } = setup({ down: true })
    renderAt('/historial')
    expect(await screen.findByText('Sin conexión · 1 cambio por enviar')).toBeInTheDocument()
    // A few times in vain: the next one that the list does on its own is now far away.
    for (let i = 0; i < 4; i++) await userEvent.click(await findRetry())
    await waitFor(() => expect(useList.getState().failures).toBeGreaterThan(4))
    signal.down = false
    await userEvent.click(await findRetry())
    expect(await inHistory('Pan')).toBeInTheDocument()
    await waitFor(() => expect(outbox()).toEqual([]))
    expect(marks).toEqual(['pan'])
  })
})
