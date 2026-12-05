import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'
import type { SessionInfo } from '../shared/api'
import { App } from './App'
import { request } from './api'
import { safeReturnPath, useSession } from './session'
import { jsonResponse, mockApi } from './test/fetch'

const EMAIL = 'ana@example.com'
const anonymous: SessionInfo = { authenticated: false, user: null, signupOpen: true }
const loggedIn: SessionInfo = { authenticated: true, user: { email: EMAIL }, signupOpen: true }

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
})

afterEach(() => {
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
    })
    const location = renderAt('/entrar')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'mi-clave-larga{Enter}')
    expect(await screen.findByText(EMAIL)).toBeInTheDocument()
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
    })
    const location = renderAt('/entrar?next=https%3A%2F%2Fevil.example')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'mi-clave-larga{Enter}')
    await screen.findByText(EMAIL)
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

  it('logs out with «Salir»', async () => {
    const { calls } = mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    })
    renderAt('/')
    await userEvent.click(await screen.findByRole('button', { name: 'Salir' }))
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument()
    expect(calls.map((c) => c.key)).toContain('POST /api/auth/logout')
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
    })
    const location = renderAt('/registro')
    await userEvent.type(await screen.findByLabelText('Correo'), EMAIL)
    await userEvent.type(screen.getByLabelText('Contraseña'), 'una-clave-larga')
    await userEvent.type(screen.getByLabelText('Repite la contraseña'), 'una-clave-larga{Enter}')
    expect(await screen.findByText(EMAIL)).toBeInTheDocument()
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
    const { calls } = mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'GET /api/list': () =>
        jsonResponse({ error: 'Necesitas entrar de nuevo.', code: 'unauthorized' }, 401),
      'POST /api/auth/login': () => jsonResponse(loggedIn),
    })
    renderAt('/')
    expect(await screen.findByRole('button', { name: 'Salir' })).toBeInTheDocument()
    await request('GET', '/list').catch(() => {})
    const dialog = await screen.findByRole('dialog', { name: 'Tu sesión terminó' })
    expect(screen.getByRole('button', { name: 'Salir', hidden: true })).toBeInTheDocument()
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
  })

  it('can switch to another account instead', async () => {
    mockApi({
      'GET /api/auth/session': () => jsonResponse(loggedIn),
      'GET /api/list': () =>
        jsonResponse({ error: 'Necesitas entrar de nuevo.', code: 'unauthorized' }, 401),
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    })
    renderAt('/')
    await screen.findByRole('button', { name: 'Salir' })
    await request('GET', '/list').catch(() => {})
    const dialog = await screen.findByRole('dialog', { name: 'Tu sesión terminó' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Entrar con otra cuenta' }))
    expect(await screen.findByLabelText('Correo')).toHaveValue('')
  })
})
