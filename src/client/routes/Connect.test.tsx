import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'
import type { AuthorizeDecisionResponse, OAuthClientResponse } from '../../shared/oauth'
import { useSession } from '../session'
import { type Handler, jsonResponse, mockApi } from '../test/fetch'
import { Connect } from './Connect'

const session = useSession.getState()
const QUERY =
  'response_type=code&client_id=cliente-1&redirect_uri=https%3A%2F%2Fclaude.example%2Fcallback&code_challenge=abc&code_challenge_method=S256&state=xyz'
const BACK = 'https://claude.example/callback?code=un-codigo&state=xyz'
const CLIENT: OAuthClientResponse = { clientName: 'Claude', redirectHost: 'claude.example' }

function setup(query: string = QUERY) {
  const user = userEvent.setup()
  const location = memoryLocation({ path: `/conectar${query ? `?${query}` : ''}`, record: true })
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <Connect />
    </Router>,
  )
  return { user, location }
}

/** window.location cannot be spied on in jsdom: it is swapped for one whose assign is a mock. */
function stubAssign() {
  const assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, assign })
  return assign
}

function withClient(routes: Record<string, Handler> = {}) {
  return mockApi({
    'GET /api/oauth/client': () => jsonResponse(CLIENT),
    ...routes,
  })
}

const decided = (redirectTo: string) => () =>
  jsonResponse({ redirectTo } satisfies AuthorizeDecisionResponse)

beforeEach(() => {
  useSession.setState({
    status: 'authenticated',
    user: { id: 'cuenta-de-ana', email: 'ana@example.com' },
  })
})

afterEach(() => {
  useSession.setState(session, true)
  vi.unstubAllGlobals()
})

describe('Conectar', () => {
  it('asks for the name of the app and shows what it will be able to do', async () => {
    const api = withClient()
    setup()
    expect(screen.getByRole('img', { name: 'Cargando' })).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { name: '«Claude» quiere usar tu lista de compras' }),
    ).toBeInTheDocument()
    const fetched = api.fetchMock.mock.calls[0]?.[0]
    const asked = new URL(String(fetched), 'http://localhost')
    expect(asked.pathname).toBe('/api/oauth/client')
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      client_id: 'cliente-1',
      redirect_uri: 'https://claude.example/callback',
    })
    expect(
      within(screen.getByRole('list', { name: 'Lo que podrá hacer' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Ver lo que falta y lo comprado',
      'Ver el historial de lo que has comprado',
      'Añadir artículos',
      'Marcarlos como comprados',
      'Quitar artículos y vaciar la lista',
    ])
    expect(
      screen.getByText(
        'Entraste como ana@example.com. Puedes desconectarla cuando quieras en Ajustes.',
      ),
    ).toBeInTheDocument()
    expect(document.title).toBe('Conectar · Compras')
  })

  it('says plainly where it goes back to, as the server read it, whatever the name says', async () => {
    withClient({
      'GET /api/oauth/client': () =>
        jsonResponse({ clientName: 'Claude', redirectHost: 'otro-sitio.example' }),
    })
    setup()
    const destination = await screen.findByText(/Al permitir, volverás a/)
    expect(destination).toHaveTextContent('Al permitir, volverás a otro-sitio.example.')
    expect(within(destination).getByText('otro-sitio.example').tagName).toBe('STRONG')
  })

  it('sends the query exactly as it arrived, decoded nowhere', async () => {
    const assign = stubAssign()
    const raw =
      'response_type=code&client_id=cliente-1&redirect_uri=https%3A%2F%2Fclaude.example%2Fcb%3Fx%3D%2525&code_challenge=abc&code_challenge_method=S256&state=a%2541+b%2Bc'
    const api = withClient({ 'POST /api/oauth/authorize': decided(BACK) })
    const { user } = setup(raw)
    await user.click(await screen.findByRole('button', { name: 'Permitir' }))
    expect(api.calls.at(-1)).toMatchObject({ body: { approve: true, query: raw } })
    // Decoded once: the redirect_uri the server is asked about is the real one.
    const asked = new URL(String(api.fetchMock.mock.calls[0]?.[0]), 'http://localhost')
    expect(asked.searchParams.get('redirect_uri')).toBe('https://claude.example/cb?x=%25')
    await waitFor(() => expect(assign).toHaveBeenCalledWith(BACK))
  })

  it('reads the raw query of the browser when there is no other router', async () => {
    const raw = 'client_id=cliente-1&redirect_uri=https%3A%2F%2Fclaude.example%2Fcb&state=a%2541+b'
    window.history.replaceState(null, '', `/conectar?${raw}`)
    const assign = stubAssign()
    const api = withClient({ 'POST /api/oauth/authorize': decided(BACK) })
    const user = userEvent.setup()
    render(<Connect />)
    await user.click(await screen.findByRole('button', { name: 'Permitir' }))
    expect(api.calls.at(-1)).toMatchObject({ body: { approve: true, query: raw } })
    await waitFor(() => expect(assign).toHaveBeenCalledWith(BACK))
    window.history.replaceState(null, '', '/')
  })

  it('«Permitir» sends the request as it came and goes back to the app', async () => {
    const assign = stubAssign()
    const api = withClient({ 'POST /api/oauth/authorize': decided(BACK) })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Permitir' }))
    expect(api.calls.at(-1)).toMatchObject({
      key: 'POST /api/oauth/authorize',
      body: { approve: true, query: QUERY },
    })
    await waitFor(() => expect(assign).toHaveBeenCalledWith(BACK))
    // On its way out: nothing else can be pressed.
    expect(screen.getByRole('button', { name: 'Permitir' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
  })

  it('«Cancelar» sends the refusal and goes back to the app', async () => {
    const assign = stubAssign()
    const denied = 'https://claude.example/callback?error=access_denied&state=xyz'
    const api = withClient({ 'POST /api/oauth/authorize': decided(denied) })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Cancelar' }))
    expect(api.calls.at(-1)).toMatchObject({
      key: 'POST /api/oauth/authorize',
      body: { approve: false, query: QUERY },
    })
    await waitFor(() => expect(assign).toHaveBeenCalledWith(denied))
  })

  it('waits for the answer with the buttons disabled', async () => {
    const assign = stubAssign()
    let answer: (response: Response) => void = () => undefined
    withClient({
      'POST /api/oauth/authorize': () =>
        new Promise<Response>((resolve) => {
          answer = resolve
        }),
    })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Permitir' }))
    expect(screen.getByRole('button', { name: 'Permitir' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    answer(jsonResponse({ redirectTo: BACK }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith(BACK))
  })

  it('says why it failed and lets you try again', async () => {
    const assign = stubAssign()
    let fail = true
    withClient({
      'POST /api/oauth/authorize': () =>
        fail
          ? jsonResponse(
              { error: 'La petición caducó. Vuelve a Claude.', code: 'bad_request' },
              400,
            )
          : jsonResponse({ redirectTo: BACK }),
    })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Permitir' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La petición caducó. Vuelve a Claude.',
    )
    expect(assign).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Permitir' })).toBeEnabled()

    fail = false
    await user.click(screen.getByRole('button', { name: 'Permitir' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith(BACK))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    ['the app is not known', 404],
    ['the redirect_uri is not one it registered', 400],
  ])('shows an invalid request when %s', async (_, status) => {
    withClient({
      'GET /api/oauth/client': () =>
        jsonResponse({ error: 'No existe.', code: 'not_found' }, status),
    })
    setup()
    expect(
      await screen.findByRole('heading', { name: 'Esta petición no es válida' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Vuelve a Claude e inténtalo de nuevo desde allí.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Permitir' })).not.toBeInTheDocument()
  })

  it.each([
    ['client_id', ''],
    ['redirect_uri', 'client_id=cliente-1&state=xyz'],
  ])('shows an invalid request without asking when there is no %s', async (_, query) => {
    const api = mockApi({})
    const { user, location } = setup(query)
    expect(
      await screen.findByRole('heading', { name: 'Esta petición no es válida' }),
    ).toBeInTheDocument()
    expect(api.calls).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Ir a la lista' }))
    expect(location.history.at(-1)).toBe('/')
  })

  it('offers to try again when the server cannot be reached', async () => {
    let online = false
    mockApi({
      'GET /api/oauth/client': () =>
        online ? jsonResponse(CLIENT) : Promise.reject(new TypeError('Failed to fetch')),
    })
    const { user } = setup()
    expect(await screen.findByRole('heading', { name: 'No se pudo cargar' })).toBeInTheDocument()
    online = true
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(
      await screen.findByRole('heading', { name: '«Claude» quiere usar tu lista de compras' }),
    ).toBeInTheDocument()
  })
})
