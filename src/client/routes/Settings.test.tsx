import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'
import type { ConnectionInfo } from '../../shared/oauth'
import type { CreatedTokenResponse, PersonalTokenInfo } from '../../shared/tokens'
import { type BeforeInstallPromptEvent, usePwa } from '../pwa/state'
import { useSession } from '../session'
import { type Handler, jsonResponse, mockApi } from '../test/fetch'
import { Toaster } from '../ui/Toaster'
import { useToast } from '../ui/toast'
import { Settings } from './Settings'

const pwa = usePwa.getState()
const session = useSession.getState()

function setup() {
  const user = userEvent.setup()
  render(
    <Router hook={memoryLocation({ path: '/ajustes' }).hook}>
      <Settings />
      <Toaster />
    </Router>,
  )
  const install = screen.getByRole('region', { name: 'Instalar la app' })
  return { user, install }
}

function offer(outcome: 'accepted' | 'dismissed') {
  const prompt = vi.fn(async () => {})
  const event = Object.assign(new Event('beforeinstallprompt'), {
    prompt,
    userChoice: Promise.resolve({ outcome }),
  }) satisfies BeforeInstallPromptEvent
  return { event, prompt }
}

beforeEach(() => {
  useSession.setState({
    status: 'authenticated',
    user: { id: 'cuenta-de-ana', email: 'ana@example.com' },
  })
  mockApi({
    'GET /api/tokens': () => jsonResponse({ tokens: [] }),
    'GET /api/connections': () => jsonResponse({ connections: [] }),
  })
})

afterEach(() => {
  usePwa.setState(pwa, true)
  useSession.setState(session, true)
  useToast.setState({ toast: null })
  vi.unstubAllGlobals()
})

describe('Ajustes', () => {
  it('shows the account', () => {
    setup()
    const account = screen.getByRole('region', { name: 'Cuenta' })
    expect(within(account).getByText('ana@example.com')).toBeInTheDocument()
    expect(within(account).getByRole('button', { name: 'Salir' })).toBeInTheDocument()
  })

  it('explains how to install the app when the browser does not offer it', () => {
    const { install } = setup()
    expect(within(install).queryByRole('button', { name: 'Instalar' })).not.toBeInTheDocument()
    const steps = within(install).getByRole('list', { name: 'Cómo instalarla' })
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((step) => step.textContent),
    ).toEqual([
      'En Chrome: menú ⋮ → Enviar, guardar y compartir → Instalar página como app.',
      'En iPhone: Compartir → Añadir a pantalla de inicio.',
    ])
  })

  it('installs with the dialog of the browser when it offers one', async () => {
    const { event, prompt } = offer('accepted')
    usePwa.setState({ installOffer: event })
    const { user, install } = setup()
    expect(within(install).queryByRole('list')).not.toBeInTheDocument()

    await user.click(within(install).getByRole('button', { name: 'Instalar' }))
    expect(prompt).toHaveBeenCalledOnce()
    // The browser says so when it is installed.
    usePwa.setState({ installed: true })
    expect(await within(install).findByText('Ya la tienes instalada.')).toBeInTheDocument()
  })

  it('goes back to the steps when the dialog was dismissed', async () => {
    usePwa.setState({ installOffer: offer('dismissed').event })
    const { user, install } = setup()
    await user.click(within(install).getByRole('button', { name: 'Instalar' }))
    expect(await within(install).findByRole('list', { name: 'Cómo instalarla' })).toBeVisible()
  })

  it('says when it already is the installed app', () => {
    usePwa.setState({ installed: true })
    const { install } = setup()
    expect(within(install).getByText('Ya la tienes instalada.')).toBeInTheDocument()
    expect(within(install).queryByRole('list')).not.toBeInTheDocument()
  })
})

const HOUR = 60 * 60 * 1000
const MCP = 'http://localhost:3000/mcp'

function token(name: string, fields: Partial<PersonalTokenInfo> = {}): PersonalTokenInfo {
  return {
    id: `id-${name.toLowerCase().replace(/\W+/g, '-')}`,
    name,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    ...fields,
  }
}

function withTokens(tokens: PersonalTokenInfo[], routes: Record<string, Handler> = {}) {
  return mockApi({
    'GET /api/tokens': () => jsonResponse({ tokens }),
    'GET /api/connections': () => jsonResponse({ connections: [] }),
    ...routes,
  })
}

describe('Ajustes › Conectar con Claude', () => {
  it('shows the address of the MCP, the steps, and copies it', async () => {
    const { user } = setup()
    const claude = screen.getByRole('region', { name: 'Conectar con Claude' })
    expect(within(claude).getByText(MCP)).toBeInTheDocument()
    expect(
      within(within(claude).getByRole('list', { name: 'Cómo conectar Claude' }))
        .getAllByRole('listitem')
        .map((step) => step.textContent),
    ).toEqual([
      'En Claude, abre Ajustes → Conectores.',
      'Añadir conector personalizado y pega la dirección.',
      'Conectar y luego Permitir aquí.',
    ])

    await user.click(within(claude).getByRole('button', { name: 'Copiar la dirección' }))
    expect(await navigator.clipboard.readText()).toBe(MCP)
    expect(await screen.findByText('Dirección copiada')).toBeInTheDocument()
  })
})

describe('Ajustes › Tokens personales', () => {
  it('lists each token with when it was made and last used, never the token', async () => {
    withTokens([
      token('Claude Code (portátil)', {
        lastUsedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
      }),
      token('Servidor'),
    ])
    setup()
    const tokens = screen.getByRole('region', { name: 'Tokens personales' })
    const rows = within(
      await within(tokens).findByRole('list', { name: 'Tus tokens' }),
    ).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Claude Code \(portátil\)Creado el \d+ \S+ · usado hace 2 hRevocar$/),
      expect.stringMatching(/^ServidorCreado el \d+ \S+ · sin usarRevocar$/),
    ])
    expect(within(tokens).getByText(/x-api-key: cpat_…/)).toBeInTheDocument()
  })

  it('creates a token and shows it once, with the command for Claude Code', async () => {
    const created: CreatedTokenResponse = {
      ...token('Portátil'),
      token: 'cpat_ejemplo-de-token-de-cuarenta-y-tres-caracteres',
    }
    const api = withTokens([], { 'POST /api/tokens': () => jsonResponse(created, 201) })
    const { user } = setup()
    const tokens = screen.getByRole('region', { name: 'Tokens personales' })
    await user.click(await within(tokens).findByRole('button', { name: 'Crear token' }))

    const form = screen.getByRole('dialog', { name: 'Crear un token' })
    await user.type(within(form).getByLabelText('Nombre'), 'Portátil')
    await user.click(within(form).getByRole('button', { name: 'Crear' }))
    expect(api.calls.at(-1)).toMatchObject({ key: 'POST /api/tokens', body: { name: 'Portátil' } })

    const shown = await screen.findByRole('dialog', { name: 'Tu token' })
    expect(within(shown).getByText(created.token)).toBeInTheDocument()
    const command = `claude mcp add --transport http compras ${MCP} --header "x-api-key: ${created.token}"`
    expect(within(shown).getByText(command)).toBeInTheDocument()
    await user.click(within(shown).getByRole('button', { name: 'Copiar comando' }))
    expect(await navigator.clipboard.readText()).toBe(command)
    await user.click(within(shown).getByRole('button', { name: 'Copiar token' }))
    expect(await navigator.clipboard.readText()).toBe(created.token)

    await user.click(within(shown).getByRole('button', { name: 'Listo' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(within(tokens).getByRole('listitem')).toHaveTextContent('Portátil')
    expect(screen.queryByText(created.token)).not.toBeInTheDocument()
  })

  it('cannot be closed while the token is being made, so it is never lost', async () => {
    let answer: (response: Response) => void = () => undefined
    withTokens([], {
      'POST /api/tokens': () =>
        new Promise<Response>((resolve) => {
          answer = resolve
        }),
    })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Crear token' }))
    const form = screen.getByRole('dialog', { name: 'Crear un token' })
    await user.type(within(form).getByLabelText('Nombre'), 'Portátil')
    await user.click(within(form).getByRole('button', { name: 'Crear' }))
    expect(within(form).getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Crear un token' })).toBeInTheDocument()

    answer(jsonResponse({ ...token('Portátil'), token: 'cpat_ejemplo' }, 201))
    expect(await screen.findByRole('dialog', { name: 'Tu token' })).toBeInTheDocument()
  })

  it('says why it could not create one, and keeps the name', async () => {
    withTokens([], {
      'POST /api/tokens': () =>
        jsonResponse(
          { error: 'Ya tienes 20 tokens. Revoca alguno que ya no uses.', code: 'too_many_tokens' },
          409,
        ),
    })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Crear token' }))
    const form = screen.getByRole('dialog', { name: 'Crear un token' })
    await user.type(within(form).getByLabelText('Nombre'), 'Otro más')
    await user.click(within(form).getByRole('button', { name: 'Crear' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Ya tienes 20 tokens. Revoca alguno que ya no uses.',
    )
    expect(within(form).getByLabelText('Nombre')).toHaveValue('Otro más')
  })

  it('asks before revoking, and then the token goes', async () => {
    const api = withTokens([token('Portátil'), token('Servidor')], {
      'DELETE /api/tokens/:id': () => new Response(null, { status: 204 }),
    })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Revocar Portátil' }))
    const confirm = screen.getByRole('alertdialog', { name: '¿Revocar «Portátil»?' })
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }))
    expect(api.calls.some((call) => call.key.startsWith('DELETE'))).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Revocar Portátil' }))
    await user.click(
      within(screen.getByRole('alertdialog', { name: '¿Revocar «Portátil»?' })).getByRole(
        'button',
        {
          name: 'Revocar',
        },
      ),
    )
    expect(api.calls.at(-1)?.key).toBe('DELETE /api/tokens/id-port-til')
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Revocar Portátil' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: 'Revocar Servidor' })).toBeInTheDocument()
    expect(await screen.findByText('Token revocado')).toBeInTheDocument()
  })

  it('offers to try again when the tokens do not load', async () => {
    let fail = true
    mockApi({
      'GET /api/connections': () => jsonResponse({ connections: [] }),
      'GET /api/tokens': () =>
        fail
          ? Promise.reject(new TypeError('Failed to fetch'))
          : jsonResponse({ tokens: [token('Portátil')] }),
    })
    const { user } = setup()
    const tokens = screen.getByRole('region', { name: 'Tokens personales' })
    expect(await within(tokens).findByText('No se pudieron cargar los tokens.')).toBeInTheDocument()
    fail = false
    await user.click(within(tokens).getByRole('button', { name: 'Reintentar' }))
    expect(await within(tokens).findByText('Portátil')).toBeInTheDocument()
  })
})

function connection(clientName: string, fields: Partial<ConnectionInfo> = {}): ConnectionInfo {
  return {
    clientId: `cliente-${clientName.toLowerCase().replace(/\W+/g, '-')}`,
    clientName,
    connectedAt: new Date().toISOString(),
    lastUsedAt: null,
    ...fields,
  }
}

function withConnections(connections: ConnectionInfo[], routes: Record<string, Handler> = {}) {
  return mockApi({
    'GET /api/tokens': () => jsonResponse({ tokens: [] }),
    'GET /api/connections': () => jsonResponse({ connections }),
    ...routes,
  })
}

describe('Ajustes › Apps conectadas', () => {
  it('sits between «Conectar con Claude» and «Tokens personales»', () => {
    setup()
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Cuenta',
      'Instalar la app',
      'Conectar con Claude',
      'Apps conectadas',
      'Tokens personales',
    ])
  })

  it('lists each app with since when it is connected and its last use', async () => {
    withConnections([
      connection('Claude', { lastUsedAt: new Date(Date.now() - 3 * 60_000).toISOString() }),
      connection('App sin nombre'),
    ])
    setup()
    const apps = screen.getByRole('region', { name: 'Apps conectadas' })
    const rows = within(
      await within(apps).findByRole('list', { name: 'Tus apps conectadas' }),
    ).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^ClaudeDesde el \d+ \S+ · usada hace 3 minDesconectar$/),
      expect.stringMatching(/^App sin nombreDesde el \d+ \S+ · sin usarDesconectar$/),
    ])
  })

  it('says there are none yet and points to the steps', async () => {
    setup()
    const apps = screen.getByRole('region', { name: 'Apps conectadas' })
    expect(
      await within(apps).findByText(
        'Ninguna todavía. Sigue los pasos de arriba para conectar Claude.',
      ),
    ).toBeInTheDocument()
    expect(within(apps).queryByRole('list')).not.toBeInTheDocument()
  })

  it('asks before disconnecting, and then the app goes', async () => {
    const api = withConnections([connection('Claude'), connection('Otra app')], {
      'DELETE /api/connections/:clientId': () => new Response(null, { status: 204 }),
    })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Desconectar Claude' }))
    const confirm = screen.getByRole('alertdialog', { name: '¿Desconectar «Claude»?' })
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }))
    expect(api.calls.some((call) => call.key.startsWith('DELETE'))).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Desconectar Claude' }))
    await user.click(
      within(screen.getByRole('alertdialog', { name: '¿Desconectar «Claude»?' })).getByRole(
        'button',
        { name: 'Desconectar' },
      ),
    )
    expect(api.calls.at(-1)?.key).toBe('DELETE /api/connections/cliente-claude')
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Desconectar Claude' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: 'Desconectar Otra app' })).toBeInTheDocument()
    expect(await screen.findByText('«Claude» desconectada')).toBeInTheDocument()
  })

  it('takes an app already gone as disconnected', async () => {
    withConnections([connection('Claude')], {
      'DELETE /api/connections/:clientId': () =>
        jsonResponse({ error: 'No existe.', code: 'not_found' }, 404),
    })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Desconectar Claude' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Desconectar' }),
    )
    expect(await screen.findByText('«Claude» desconectada')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Desconectar Claude' })).not.toBeInTheDocument()
  })

  it('keeps the app and says why when it cannot disconnect it', async () => {
    withConnections([connection('Claude')], {
      'DELETE /api/connections/:clientId': () => Promise.reject(new TypeError('Failed to fetch')),
    })
    const { user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Desconectar Claude' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Desconectar' }),
    )
    expect(await screen.findByText('No hay conexión con el servidor.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Desconectar Claude' })).toBeInTheDocument()
  })

  it('offers to try again when the apps do not load', async () => {
    let fail = true
    mockApi({
      'GET /api/tokens': () => jsonResponse({ tokens: [] }),
      'GET /api/connections': () =>
        fail
          ? Promise.reject(new TypeError('Failed to fetch'))
          : jsonResponse({ connections: [connection('Claude')] }),
    })
    const { user } = setup()
    const apps = screen.getByRole('region', { name: 'Apps conectadas' })
    expect(
      await within(apps).findByText('No se pudieron cargar las apps conectadas.'),
    ).toBeInTheDocument()
    fail = false
    await user.click(within(apps).getByRole('button', { name: 'Reintentar' }))
    expect(await within(apps).findByText('Claude')).toBeInTheDocument()
    expect(
      within(apps).queryByText('No se pudieron cargar las apps conectadas.'),
    ).not.toBeInTheDocument()
  })
})
