import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'
import type { Item } from '../../shared/item'
import type { Product } from '../../shared/products'
import { useList } from '../list/store'
import { usePwa } from '../pwa/state'
import { type Handler, mockApi } from '../test/fetch'
import { fakeListServer } from '../test/listServer'
import { Toaster } from '../ui/Toaster'
import { dismissToast, useToast } from '../ui/toast'
import { List, restoredMessage } from './List'

const T0 = Date.UTC(2026, 11, 5, 12)
const BOUGHT_AT = new Date(T0 + 60_000).toISOString()
let arrivals = 0

function item(id: string, name: string, extra: Partial<Item> = {}): Item {
  const createdAt = new Date(T0 + ++arrivals).toISOString()
  return {
    id,
    name,
    quantity: '',
    section: 'aisles',
    boughtAt: null,
    createdAt,
    updatedAt: createdAt,
    ...extra,
  }
}

const offline: Handler = () => Promise.reject(new TypeError('Failed to fetch'))

function setup(
  items: Item[] = [],
  routes: (server: ReturnType<typeof fakeListServer>) => Record<string, Handler> = () => ({}),
  products: Product[] = [],
) {
  const server = fakeListServer(items, products)
  const api = mockApi({ ...server.routes, ...routes(server) })
  const location = memoryLocation({ path: '/', record: true })
  const user = userEvent.setup()
  render(
    <Router hook={location.hook}>
      <List />
      <Toaster />
    </Router>,
  )
  return { server, api, location, user }
}

const names = (container: HTMLElement = document.body) =>
  within(container)
    .queryAllByRole('checkbox')
    .map((row) => row.getAttribute('aria-label'))

/** What a screen reader hears from the list: the polite live region. */
const live = () => document.querySelector<HTMLElement>('p[aria-live="polite"]')

const section = (heading: string) =>
  screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement

beforeEach(() => {
  useList.getState().reset()
  dismissToast()
})

const pwa = usePwa.getState()

afterEach(() => {
  useList.getState().reset()
  usePwa.setState(pwa, true)
  vi.unstubAllGlobals()
})

describe('the list screen', () => {
  it('invites to add the first things, and adds several at once', async () => {
    const { server, user } = setup()
    expect(await screen.findByRole('heading', { name: 'Tu lista está vacía' })).toBeInTheDocument()
    expect(screen.getByText('Nada por comprar')).toBeInTheDocument()

    const field = screen.getByLabelText('Añadir a la lista')
    await user.type(field, 'leche, 2 aguacates{Enter}')
    expect(field).toHaveValue('')
    // Each one in its section, at once.
    expect(names(section('Produce · 1'))).toEqual(['Aguacates, 2'])
    expect(names(section('Dairy · 1'))).toEqual(['Leche'])
    expect(screen.getByText('2 por comprar')).toBeInTheDocument()
    await vi.waitFor(() =>
      expect(server.state.items.map((i) => [i.name, i.quantity])).toEqual([
        ['Leche', ''],
        ['Aguacates', '2'],
      ]),
    )
  })

  it('shows the sections in the order of the store, without the empty ones', async () => {
    setup([
      item('a', 'Café'),
      item('b', 'Leche', { section: 'dairy' }),
      item('c', 'Aguacates', { section: 'produce', quantity: '2' }),
    ])
    await screen.findByText('3 por comprar')
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Produce · 1',
      'Dairy · 1',
      'Pasillos · 1',
    ])
  })

  it('puts each thing in its section, and remembers where you move it', async () => {
    const { server, user } = setup()
    const field = await screen.findByLabelText('Añadir a la lista')
    await user.type(field, 'tortillas, leche, pechuga de pollo, fresas, jugo de naranja{Enter}')
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Produce · 1',
      'Dairy · 1',
      'Carnes · 1',
      'Pasillos · 2',
    ])
    expect(names(section('Pasillos · 2'))).toEqual(['Tortillas', 'Jugo de naranja'])

    await user.click(screen.getByRole('button', { name: 'Editar Tortillas' }))
    const sheet = screen.getByRole('dialog', { name: 'Editar Tortillas' })
    await user.click(within(sheet).getByRole('button', { name: 'Dairy' }))
    expect(
      within(sheet).getByText('La próxima vez, «Tortillas» irá directo a Dairy.'),
    ).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Pasillos' }))
    expect(within(sheet).queryByText(/La próxima vez/)).not.toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Dairy' }))
    await user.click(within(sheet).getByRole('button', { name: 'Listo' }))
    // In the order they came: Tortillas first.
    expect(names(section('Dairy · 2'))).toEqual(['Tortillas', 'Leche'])

    // Gone and added again: straight to Dairy.
    await user.click(screen.getByRole('button', { name: 'Editar Tortillas' }))
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    await user.type(field, 'Tortillas{Enter}')
    expect(names(section('Dairy · 2'))).toEqual(['Leche', 'Tortillas'])
    await vi.waitFor(() =>
      expect(server.state.items.find((i) => i.name === 'Tortillas')?.section).toBe('dairy'),
    )
  })

  it('suggests what the list has had, and adds the one chosen in its section', async () => {
    const { server, user } = setup([], undefined, [
      { name: 'Leche', section: 'dairy', timesAdded: 4, lastAddedAt: BOUGHT_AT },
      { name: 'Lechuga', section: 'produce', timesAdded: 2, lastAddedAt: BOUGHT_AT },
    ])
    await screen.findByRole('heading', { name: 'Tu lista está vacía' })
    const field = screen.getByRole('combobox', { name: 'Añadir a la lista' })
    await user.type(field, 'le')
    const suggestions = screen.getByRole('listbox', { name: 'Sugerencias' })
    expect(
      within(suggestions)
        .getAllByRole('option')
        .map((option) => option.getAttribute('aria-label')),
    ).toEqual(['Leche, Dairy', 'Lechuga, Produce'])

    await user.keyboard('{ArrowDown}{Enter}')
    expect(names(section('Dairy · 1'))).toEqual(['Leche'])
    expect(field).toHaveValue('')

    // What is already there says so; a tap adds another one, with its quantity.
    await user.type(field, '3 le')
    expect(screen.getByRole('option', { name: 'Leche, en la lista' })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'Lechuga, Produce' }))
    expect(names(section('Produce · 1'))).toEqual(['Lechuga, 3'])
    expect(field).toHaveFocus()
    await vi.waitFor(() =>
      expect(server.state.items.map((i) => [i.name, i.quantity, i.section])).toEqual([
        ['Leche', '', 'dairy'],
        ['Lechuga', '3', 'produce'],
      ]),
    )
  })

  it('offers the new version, and puts it in when asked', async () => {
    const applyUpdate = vi.fn(async () => {})
    const { user } = setup([item('a', 'Leche')])
    await screen.findByText('1 por comprar')
    expect(screen.queryByText('Nueva versión')).not.toBeInTheDocument()

    usePwa.setState({ updateReady: true, applyUpdate })
    const notice = await screen.findByText('Nueva versión')
    expect(notice.closest('[role="status"]')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Actualizar' }))
    expect(applyUpdate).toHaveBeenCalledOnce()
  })

  it('tells when something was already there', async () => {
    const { user } = setup([item('a', 'Leche')])
    await user.type(await screen.findByLabelText('Añadir a la lista'), 'leches, pan{Enter}')
    expect(
      screen.getByText('Añadido a Pasillos: Pan · Leche ya estaba en la lista'),
    ).toBeInTheDocument()
    expect(names()).toEqual(['Leche', 'Pan'])
  })

  it('marks in the store and unmarks', async () => {
    const { server, user } = setup([item('a', 'Leche'), item('b', 'Pan')])
    await user.click(await screen.findByRole('checkbox', { name: 'Leche' }))
    // What is bought goes down to «Comprado», folded.
    expect(names()).toEqual(['Pan'])
    expect(screen.getByText('1 por comprar')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Comprado · 1' }))
    expect(screen.getByRole('checkbox', { name: 'Leche' })).toBeChecked()
    await user.click(screen.getByRole('checkbox', { name: 'Pan' }))
    expect(screen.getByText('No te falta nada.')).toBeInTheDocument()
    expect(screen.getByText('Nada por comprar')).toBeInTheDocument()

    await user.click(screen.getByRole('checkbox', { name: 'Leche' }))
    expect(screen.getByRole('checkbox', { name: 'Leche' })).not.toBeChecked()
    await vi.waitFor(() =>
      expect(server.state.items.map((i) => [i.name, i.boughtAt !== null])).toEqual([
        ['Leche', false],
        ['Pan', true],
      ]),
    )
  })

  it('keeps the keyboard in place: marking moves the focus to the next row', async () => {
    const { user } = setup([item('a', 'Leche'), item('b', 'Pan'), item('c', 'Café')])
    ;(await screen.findByRole('checkbox', { name: 'Leche' })).focus()
    await user.keyboard(' ')
    expect(screen.getByRole('checkbox', { name: 'Pan' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('checkbox', { name: 'Café' })).toHaveFocus()
    await user.keyboard(' ')
    // Nothing left to buy: the focus goes to «Comprado».
    expect(screen.getByRole('button', { name: 'Comprado · 3' })).toHaveFocus()
  })

  it('edits the name, the quantity and the section in the sheet', async () => {
    const { server, user } = setup([item('a', 'Leche'), item('b', 'Pan')])
    await user.click(await screen.findByRole('button', { name: 'Editar Leche' }))
    const sheet = screen.getByRole('dialog', { name: 'Editar Leche' })
    await user.type(within(sheet).getByLabelText('Cantidad'), '1 galón')
    expect(within(sheet).getByRole('button', { name: 'Pasillos' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await user.click(within(sheet).getByRole('button', { name: 'Dairy' }))
    await user.click(within(sheet).getByRole('button', { name: 'Listo' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(names(section('Dairy · 1'))).toEqual(['Leche, 1 galón'])
    expect(names(section('Pasillos · 1'))).toEqual(['Pan'])
    await vi.waitFor(() =>
      expect(server.state.items[0]).toMatchObject({ quantity: '1 galón', section: 'dairy' }),
    )
  })

  it('does not take a name that is already in the list', async () => {
    const { server, user } = setup([item('a', 'Leche'), item('b', 'Pan')])
    await user.click(await screen.findByRole('button', { name: 'Editar Pan' }))
    const sheet = screen.getByRole('dialog', { name: 'Editar Pan' })
    const name = within(sheet).getByLabelText('Nombre')
    await user.clear(name)
    await user.click(within(sheet).getByRole('button', { name: 'Listo' }))
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Escribe un nombre.')

    await user.type(name, 'leches')
    await user.click(within(sheet).getByRole('button', { name: 'Listo' }))
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Ya hay «Leches» en la lista.')
    expect(server.state.items.map((i) => i.name)).toEqual(['Leche', 'Pan'])
  })

  it('closes the sheet without saving', async () => {
    const { user } = setup([item('a', 'Leche')])
    await user.click(await screen.findByRole('button', { name: 'Editar Leche' }))
    await user.type(screen.getByLabelText('Cantidad'), '3')
    // What the browser does on Escape (jsdom does not).
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(names()).toEqual(['Leche'])
  })

  it('deletes, and «Deshacer» brings it back to its place', async () => {
    const { server, user } = setup([item('a', 'Leche'), item('b', 'Pan'), item('c', 'Café')])
    await user.click(await screen.findByRole('button', { name: 'Editar Pan' }))
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    expect(names()).toEqual(['Leche', 'Café'])
    expect(screen.getByText('Borrado')).toBeInTheDocument()
    await vi.waitFor(() => expect(server.state.items).toHaveLength(2))

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(names()).toEqual(['Leche', 'Pan', 'Café'])
    await vi.waitFor(() =>
      expect(server.state.items.map((i) => i.name)).toEqual(['Leche', 'Pan', 'Café']),
    )
  })

  it('removes what is bought, with «Deshacer»', async () => {
    const { server, user } = setup([
      item('a', 'Leche', { boughtAt: BOUGHT_AT }),
      item('b', 'Pan', { boughtAt: BOUGHT_AT }),
      item('c', 'Café'),
    ])
    await user.click(await screen.findByRole('button', { name: 'Quitar comprados' }))
    expect(screen.getByText('2 quitados')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Comprado/ })).not.toBeInTheDocument()
    await vi.waitFor(() => expect(server.state.items.map((i) => i.name)).toEqual(['Café']))

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(screen.getByRole('button', { name: 'Comprado · 2' })).toBeInTheDocument()
    await vi.waitFor(() => expect(server.state.items).toHaveLength(3))
    expect(server.state.items.every((i) => i.name === 'Café' || i.boughtAt === BOUGHT_AT)).toBe(
      true,
    )
  })

  it('empties the list after asking, with «Deshacer»', async () => {
    const { server, user } = setup([item('a', 'Leche'), item('b', 'Pan', { boughtAt: BOUGHT_AT })])
    await user.click(await screen.findByRole('button', { name: 'Menú' }))
    await user.click(screen.getByRole('menuitem', { name: 'Vaciar la lista' }))
    const confirm = screen.getByRole('alertdialog', { name: '¿Vaciar la lista?' })
    expect(confirm).toHaveAccessibleDescription(
      'Se borran los 2 artículos, pendientes y comprados.',
    )
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(server.state.items).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: 'Menú' }))
    await user.click(screen.getByRole('menuitem', { name: 'Vaciar la lista' }))
    await user.click(screen.getByRole('button', { name: 'Vaciar' }))
    expect(screen.getByRole('heading', { name: 'Tu lista está vacía' })).toBeInTheDocument()
    expect(screen.getByText('Lista vaciada')).toBeInTheDocument()
    await vi.waitFor(() => expect(server.state.items).toEqual([]))

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(names()).toEqual(['Leche'])
    expect(screen.getByRole('button', { name: 'Comprado · 1' })).toBeInTheDocument()
    await vi.waitFor(() => expect(server.state.items).toHaveLength(2))
  })

  it('cannot empty a list that is already empty', async () => {
    const { user } = setup()
    await screen.findByRole('heading', { name: 'Tu lista está vacía' })
    await user.click(screen.getByRole('button', { name: 'Menú' }))
    expect(screen.getByRole('menuitem', { name: 'Vaciar la lista' })).toBeDisabled()
  })

  it('goes to «Historial» from the menu, just before «Ajustes»', async () => {
    const { location, user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Menú' }))
    const labels = screen.getAllByRole('menuitem').map((entry) => entry.textContent)
    expect(labels.indexOf('Historial')).toBe(labels.indexOf('Ajustes') - 1)
    await user.click(screen.getByRole('menuitem', { name: 'Historial' }))
    expect(location.history.at(-1)).toBe('/historial')
  })

  it('goes to «Ajustes» from the menu', async () => {
    const { location, user } = setup()
    await user.click(await screen.findByRole('button', { name: 'Menú' }))
    await user.click(screen.getByRole('menuitem', { name: 'Ajustes' }))
    expect(location.history.at(-1)).toBe('/ajustes')
  })

  it('keeps the changes while there is no connection, and says so', async () => {
    let online = true
    const { server, user } = setup([], (fake) => ({
      'POST /api/items': (init, url) =>
        online ? (fake.routes['POST /api/items'] as Handler)(init, url) : offline(init, url),
    }))
    await screen.findByRole('heading', { name: 'Tu lista está vacía' })
    online = false
    await user.type(screen.getByLabelText('Añadir a la lista'), 'pan{Enter}')
    expect(await screen.findByText('Sin conexión · 1 cambio por enviar')).toBeInTheDocument()
    expect(names()).toEqual(['Pan'])

    online = true
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(screen.queryByText(/Sin conexión/)).not.toBeInTheDocument())
    expect(server.state.items.map((i) => i.name)).toEqual(['Pan'])
  })

  it('says at once when the connection goes, and «Enviando…» while what waited goes', async () => {
    let online = true
    let answer = () => {}
    const { server, user } = setup([], (fake) => ({
      'POST /api/items': async (init, url) => {
        if (!online) return offline(init, url)
        await new Promise<void>((resolve) => {
          answer = resolve
        })
        return (fake.routes['POST /api/items'] as Handler)(init, url)
      },
    }))
    await screen.findByRole('heading', { name: 'Tu lista está vacía' })
    online = false
    window.dispatchEvent(new Event('offline'))
    expect(await screen.findByText('Sin conexión')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Añadir a la lista'), 'pan, leche{Enter}')
    expect(await screen.findByText('Sin conexión · 1 cambio por enviar')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Añadir a la lista'), 'café{Enter}')
    expect(await screen.findByText('Sin conexión · 2 cambios por enviar')).toBeInTheDocument()

    online = true
    window.dispatchEvent(new Event('online'))
    expect(await screen.findByText('Enviando…')).toBeInTheDocument()
    answer()
    await vi.waitFor(() => expect(server.state.items).toHaveLength(2))
    answer()
    await vi.waitFor(() => expect(screen.queryByText('Enviando…')).not.toBeInTheDocument())
    expect(server.state.items.map((i) => i.name)).toEqual(['Pan', 'Leche', 'Café'])
    expect(screen.queryByText(/Sin conexión/)).not.toBeInTheDocument()
  })

  it('takes away quietly what was marked when someone had removed it', async () => {
    const { server, api, user } = setup([item('a', 'Leche'), item('b', 'Pan')])
    const milk = await screen.findByRole('checkbox', { name: 'Leche' })
    server.state.items = server.state.items.filter((i) => i.id !== 'a')
    server.state.revision++
    await user.click(milk)
    await vi.waitFor(() =>
      expect(screen.queryByRole('button', { name: /Comprado/ })).not.toBeInTheDocument(),
    )
    expect(names()).toEqual(['Pan'])
    // With how it was left, so the purchase is kept all the same.
    expect(api.calls.find((call) => call.key === 'PATCH /api/items/a')?.body).toMatchObject({
      bought: true,
      item: { name: 'Leche', quantity: '', section: 'aisles', boughtAt: expect.any(String) },
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(useToast.getState().toast).toBeNull()
  })

  it('picks up by itself what changed elsewhere, on coming back to the app', async () => {
    const { server } = setup([item('a', 'Leche')])
    expect(await screen.findByRole('checkbox', { name: 'Leche' })).toBeInTheDocument()
    // Claude added something meanwhile.
    server.state.items = [...server.state.items, item('b', 'Café')]
    server.state.revision++
    document.dispatchEvent(new Event('visibilitychange'))
    expect(await screen.findByRole('checkbox', { name: 'Café' })).toBeInTheDocument()
  })

  it('says when the list cannot be loaded, and retries', async () => {
    let online = false
    const { user } = setup([item('a', 'Leche')], (fake) => ({
      'GET /api/list': (init, url) =>
        online ? (fake.routes['GET /api/list'] as Handler)(init, url) : offline(init, url),
    }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar la lista.')
    online = true
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('checkbox', { name: 'Leche' })).toBeInTheDocument()
  })
})

describe('an item added without signal that the list already had', () => {
  const rowOf = (name: string) =>
    screen.getByRole('checkbox', { name }).closest<HTMLElement>('[data-item-id]')

  /** Leche, added here with no connection, when Claude has just added it too. */
  async function away(name = 'Leche') {
    let online = true
    const { server, api, user } = setup([item('pan', 'Pan')], (fake) =>
      Object.fromEntries(
        Object.entries(fake.routes).map(([route, answer]): [string, Handler] => [
          route,
          (init, url) => (online ? answer(init, url) : offline(init, url)),
        ]),
      ),
    )
    await screen.findByRole('checkbox', { name: 'Pan' })
    online = false
    const milk = item('claude', name, { quantity: '1 galón', section: 'dairy' })
    server.state.items = [...server.state.items, milk]
    server.state.revision++
    await user.type(screen.getByLabelText('Añadir a la lista'), 'leche{Enter}')
    await screen.findByText('Sin conexión · 1 cambio por enviar')
    expect(rowOf('Leche')?.dataset.itemId).not.toBe('claude')

    /** The signal is back, and everything is sent. */
    async function comeBack() {
      online = true
      window.dispatchEvent(new Event('online'))
      await vi.waitFor(() => expect(useList.getState()).toMatchObject({ queue: [] }))
      await vi.waitFor(() => expect(screen.queryByText(/conexión|Enviando/)).toBeNull())
    }
    const milkOnServer = () => server.state.items.filter((i) => i.id !== 'pan')
    return { server, api, user, comeBack, milkOnServer }
  }

  it('keeps the sheet open, with what was typed, and saves it in the one there is', async () => {
    const { api, user, comeBack, milkOnServer } = await away()
    await user.click(screen.getByRole('button', { name: 'Editar Leche' }))
    const sheet = screen.getByRole('dialog', { name: 'Editar Leche' })
    const quantity = within(sheet).getByLabelText('Cantidad')
    await user.type(quantity, '3 lit')
    await comeBack()

    expect(rowOf('Leche, 1 galón')?.dataset.itemId).toBe('claude')
    expect(screen.getByRole('dialog', { name: 'Editar Leche' })).toBe(sheet)
    // The very same field: the cursor and the keyboard of the phone stay too.
    expect(quantity).toHaveFocus()
    await user.keyboard('ros')
    expect(quantity).toHaveValue('3 litros')
    await user.click(within(sheet).getByRole('button', { name: 'Listo' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(names()).toEqual(['Leche, 3 litros', 'Pan'])
    // The «⋯» that opened it is another element now: the focus goes back to it.
    expect(screen.getByRole('button', { name: 'Editar Leche' })).toHaveFocus()
    await vi.waitFor(() =>
      expect(milkOnServer()).toMatchObject([{ id: 'claude', quantity: '3 litros' }]),
    )
    expect(api.calls.filter((call) => call.key.startsWith('PATCH'))).toMatchObject([
      { key: 'PATCH /api/items/claude' },
    ])
  })

  it('saves from the sheet only what was changed in it', async () => {
    const { user, comeBack, milkOnServer } = await away('Leches')
    await user.click(screen.getByRole('button', { name: 'Editar Leche' }))
    await comeBack()
    const sheet = screen.getByRole('dialog', { name: 'Editar Leches' })
    await user.click(within(sheet).getByRole('button', { name: 'Pasillos' }))
    await user.click(within(sheet).getByRole('button', { name: 'Listo' }))
    // What Claude had written was not seen on opening the sheet: it stays.
    expect(names(section('Pasillos · 2'))).toEqual(['Pan', 'Leches, 1 galón'])
    await vi.waitFor(() =>
      expect(milkOnServer()).toMatchObject([
        { name: 'Leches', quantity: '1 galón', section: 'aisles' },
      ]),
    )
  })

  it('deletes the one there is from the sheet, and «Deshacer» brings it back once', async () => {
    const { user, comeBack, milkOnServer } = await away()
    await user.click(screen.getByRole('button', { name: 'Editar Leche' }))
    await comeBack()
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    expect(names()).toEqual(['Pan'])
    await vi.waitFor(() => expect(milkOnServer()).toEqual([]))

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(names()).toEqual(['Leche, 1 galón', 'Pan'])
    await vi.waitFor(() => expect(milkOnServer()).toMatchObject([{ id: 'claude' }]))
  })

  it('keeps «Deshacer» working when it was deleted before knowing it', async () => {
    const { user, comeBack, milkOnServer } = await away()
    await user.click(screen.getByRole('button', { name: 'Editar Leche' }))
    await user.click(screen.getByRole('button', { name: 'Borrar' }))
    await comeBack()
    expect(milkOnServer()).toEqual([])
    expect(names()).toEqual(['Pan'])

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(names()).toEqual(['Leche', 'Pan'])
    expect(screen.getByRole('checkbox', { name: 'Leche' })).toHaveFocus()
    expect(live()).toHaveTextContent('Leche vuelve a la lista')
    await vi.waitFor(() => expect(milkOnServer()).toMatchObject([{ id: 'claude' }]))
    expect(names()).toEqual(['Leche', 'Pan'])
  })

  it('keeps the focus where it was: on its row, or on its «⋯»', async () => {
    const first = await away()
    screen.getByRole('checkbox', { name: 'Leche' }).focus()
    await first.comeBack()
    expect(screen.getByRole('checkbox', { name: 'Leche, 1 galón' })).toHaveFocus()

    cleanup()
    useList.getState().reset()
    const second = await away()
    screen.getByRole('button', { name: 'Editar Leche' }).focus()
    await second.comeBack()
    expect(rowOf('Leche, 1 galón')?.dataset.itemId).toBe('claude')
    expect(screen.getByRole('button', { name: 'Editar Leche' })).toHaveFocus()
  })

  it('does not take the focus from anywhere else', async () => {
    const { comeBack } = await away()
    const field = screen.getByLabelText('Añadir a la lista')
    expect(field).toHaveFocus()
    await comeBack()
    expect(field).toHaveFocus()
  })

  it('keeps the highlight of what was just added', async () => {
    const { comeBack } = await away()
    const highlight = rowOf('Leche')?.className
    expect(highlight).toContain('flash')
    await comeBack()
    expect(rowOf('Leche, 1 galón')?.className).toBe(highlight)
  })
})

describe('the keyboard', () => {
  it('goes to «Añadir…» with «/» or «n», and a letter typed there is only text', async () => {
    const { user } = setup([item('a', 'Leche')])
    await screen.findByRole('checkbox', { name: 'Leche' })
    const field = screen.getByLabelText('Añadir a la lista')

    await user.keyboard('/')
    expect(field).toHaveFocus()
    expect(field).toHaveValue('')
    // Typing: no shortcut acts.
    await user.keyboard('ne?/ x{Backspace}{Delete}{ArrowUp}')
    expect(field).toHaveValue('ne?/ ')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(names()).toEqual(['Leche'])

    field.blur()
    await user.keyboard('n')
    expect(field).toHaveFocus()
    expect(field).toHaveValue('ne?/ ')
  })

  it('moves through the list with the arrows and marks with Space', async () => {
    const { user } = setup([item('a', 'Leche'), item('b', 'Pan'), item('c', 'Café')])
    await screen.findByRole('checkbox', { name: 'Leche' })

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('checkbox', { name: 'Leche' })).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}')
    // The last one stays: no going round.
    expect(screen.getByRole('checkbox', { name: 'Café' })).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('checkbox', { name: 'Pan' })).toHaveFocus()

    await user.keyboard(' ')
    expect(names()).toEqual(['Leche', 'Café'])
    expect(screen.getByRole('checkbox', { name: 'Café' })).toHaveFocus()

    // From the «⋯» of a row too; from the page itself, up goes to the last one.
    screen.getByRole('button', { name: 'Editar Leche' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('checkbox', { name: 'Café' })).toHaveFocus()
    screen.getByRole('checkbox', { name: 'Café' }).blur()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('checkbox', { name: 'Café' })).toHaveFocus()
  })

  it('opens the sheet with «e», and no shortcut acts while it is open', async () => {
    const { user } = setup([item('a', 'Leche'), item('b', 'Pan')])
    ;(await screen.findByRole('checkbox', { name: 'Pan' })).focus()
    await user.keyboard('e')
    const sheet = screen.getByRole('dialog', { name: 'Editar Pan' })

    sheet.focus()
    await user.keyboard('{Delete}?/')
    expect(names()).toEqual(['Leche', 'Pan'])
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByLabelText('Añadir a la lista')).not.toHaveFocus()
  })

  it('deletes with Supr; «Deshacer» brings it back, focused, and says so', async () => {
    const { server, user } = setup([item('a', 'Leche'), item('b', 'Pan'), item('c', 'Café')])
    ;(await screen.findByRole('checkbox', { name: 'Pan' })).focus()
    await user.keyboard('{Delete}')
    expect(names()).toEqual(['Leche', 'Café'])
    expect(screen.getByText('Borrado')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Café' })).toHaveFocus()
    await vi.waitFor(() => expect(server.state.items).toHaveLength(2))

    // ⌫ does the same (Mac keyboards have no Supr).
    await user.keyboard('{Backspace}')
    expect(names()).toEqual(['Leche'])

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(names()).toEqual(['Leche', 'Café'])
    expect(screen.getByRole('checkbox', { name: 'Café' })).toHaveFocus()
    expect(live()).toHaveTextContent('Café vuelve a la lista')
  })

  it('never acts with Ctrl, Cmd or Alt', async () => {
    const { user } = setup([item('a', 'Leche')])
    ;(await screen.findByRole('checkbox', { name: 'Leche' })).focus()
    await user.keyboard('{Control>}e{/Control}{Meta>}{Delete}{/Meta}{Alt>}n{/Alt}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(names()).toEqual(['Leche'])
    expect(screen.getByRole('checkbox', { name: 'Leche' })).toHaveFocus()
  })

  it('shows the shortcuts with «?»', async () => {
    const { user } = setup([item('a', 'Leche')])
    await screen.findByRole('checkbox', { name: 'Leche' })
    await user.keyboard('?')
    const help = screen.getByRole('dialog', { name: 'Atajos de teclado' })
    expect(within(help).getByText('Abrir la ficha')).toBeInTheDocument()
    expect(within(help).getByText('Suprimir o retroceso')).toBeInTheDocument()
    await user.click(within(help).getByRole('button', { name: 'Entendido' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // A phone has no keyboard to speak of: the menu leaves them out.
    await user.click(screen.getByRole('button', { name: 'Menú' }))
    expect(screen.queryByRole('menuitem', { name: 'Atajos de teclado' })).not.toBeInTheDocument()
  })

  it('offers the shortcuts in the menu when there is a mouse or a trackpad', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(any-pointer: fine)' }))
    const { user } = setup([item('a', 'Leche')])
    await screen.findByRole('checkbox', { name: 'Leche' })
    await user.click(screen.getByRole('button', { name: 'Menú' }))
    await user.click(screen.getByRole('menuitem', { name: 'Atajos de teclado' }))
    expect(screen.getByRole('dialog', { name: 'Atajos de teclado' })).toBeInTheDocument()
  })
})

describe('the announcements', () => {
  it('says what was added, marked and brought back', async () => {
    const { user } = setup([item('a', 'Leche', { boughtAt: BOUGHT_AT }), item('b', 'Pan')])
    const field = await screen.findByLabelText('Añadir a la lista')
    expect(live()).toHaveAttribute('aria-live', 'polite')

    await user.type(field, '2 aguacates{Enter}')
    expect(live()).toHaveTextContent('Añadido a Produce: Aguacates')

    await user.click(screen.getByRole('checkbox', { name: 'Pan' }))
    expect(live()).toHaveTextContent('Pan: comprado')
    await user.click(screen.getByRole('checkbox', { name: 'Aguacates, 2' }))
    await user.click(screen.getByRole('button', { name: 'Comprado · 3' }))
    await user.click(screen.getByRole('checkbox', { name: 'Aguacates, 2' }))
    expect(live()).toHaveTextContent('Aguacates: pendiente')

    await user.click(screen.getByRole('button', { name: 'Quitar comprados' }))
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(live()).toHaveTextContent('2 vuelven a la lista')
  })

  it('words what comes back', () => {
    expect(restoredMessage([])).toBe('')
    expect(restoredMessage([{ name: 'Leche' }])).toBe('Leche vuelve a la lista')
    expect(restoredMessage([{ name: 'Leche' }, { name: 'Pan' }])).toBe('2 vuelven a la lista')
  })
})
