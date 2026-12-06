import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'
import { type BeforeInstallPromptEvent, usePwa } from '../pwa/state'
import { useSession } from '../session'
import { Settings } from './Settings'

const pwa = usePwa.getState()
const session = useSession.getState()

function setup() {
  const user = userEvent.setup()
  render(
    <Router hook={memoryLocation({ path: '/ajustes' }).hook}>
      <Settings />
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
})

afterEach(() => {
  usePwa.setState(pwa, true)
  useSession.setState(session, true)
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
