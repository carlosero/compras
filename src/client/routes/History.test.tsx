import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'
import {
  addMonths,
  type MonthHistoryResponse,
  type ProductHistoryResponse,
  type ProductTimes,
  periodOf,
} from '../../shared/purchases'
import { useList } from '../list/store'
import { useSession } from '../session'
import { type Handler, jsonResponse, mockApi } from '../test/fetch'
import { fakeListServer } from '../test/listServer'
import { History } from './History'

const session = useSession.getState()

function product(name: string, times: number, extra: Partial<ProductTimes> = {}): ProductTimes {
  return { name, times, section: 'aisles', lastBoughtOn: '2026-11-03', everyDays: null, ...extra }
}

/** The history goes from October to December of 2026, unless told otherwise. */
function monthOfHistory(
  month: string,
  products: ProductTimes[] = [],
  extra: Partial<MonthHistoryResponse> = {},
): MonthHistoryResponse {
  return {
    ...periodOf(month),
    month,
    currentMonth: '2026-12',
    firstMonth: '2026-10',
    times: products.reduce((sum, { times }) => sum + times, 0),
    products,
    ...extra,
  }
}

/** The last 12 months until December, with these purchases. */
function lastMonths(times: Record<string, number>) {
  return Array.from({ length: 12 }, (_, i) => {
    const month = addMonths('2026-12', i - 11)
    return { month, times: times[month] ?? 0 }
  })
}

function detail(extra: Partial<ProductHistoryResponse> = {}): ProductHistoryResponse {
  return {
    products: [],
    times: 0,
    everyDays: null,
    lastBoughtOn: null,
    months: lastMonths({}),
    purchases: [],
    today: '2026-12-24',
    ...extra,
  }
}

const november = monthOfHistory('2026-11', [
  product('Leche', 6, { section: 'dairy', everyDays: 5 }),
  product('Café', 3),
])
const december = monthOfHistory('2026-12', [product('Pan', 1, { lastBoughtOn: '2026-12-02' })])
const october = monthOfHistory('2026-10')

const milk = detail({
  products: [product('Leche', 14, { section: 'dairy', everyDays: 5, lastBoughtOn: '2026-12-20' })],
  times: 14,
  everyDays: 5,
  lastBoughtOn: '2026-12-20',
  months: lastMonths({ '2026-12': 3, '2026-11': 6 }),
  purchases: [
    { name: 'Leche', quantity: '1 galón', boughtOn: '2026-12-20' },
    { name: 'Leche', quantity: '', boughtOn: '2025-12-28' },
  ],
})

const params = (url: string) => new URL(url, 'http://localhost').searchParams

/** The three months, and the detail of anything. */
const months: Handler = (_init, url) => {
  const month = params(url).get('month') ?? '2026-12'
  const known = [october, november, december].find((answer) => answer.month === month)
  return jsonResponse(known ?? monthOfHistory(month))
}

const offline: Handler = () => Promise.reject(new TypeError('Failed to fetch'))

/** An answer that arrives when the test says. */
function later() {
  let answer: (body: unknown) => void = () => {}
  const response = new Promise<Response>((resolve) => {
    answer = (body) => resolve(jsonResponse(body))
  })
  return { response, answer }
}

function setup(path = '/historial', routes: Record<string, Handler> = {}) {
  const api = mockApi({
    // The screen opens the list too, to send what waits in it.
    ...fakeListServer().routes,
    'GET /api/purchases': months,
    'GET /api/purchases/product': () => jsonResponse(milk),
    ...routes,
  })
  const location = memoryLocation({ path, record: true })
  const user = userEvent.setup()
  render(
    <Router hook={location.hook}>
      <History />
    </Router>,
  )
  /** What was asked of the history, in order. */
  const asked = () =>
    api.fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.startsWith('/api/purchases'))
  return { location, user, asked }
}

const previous = () => screen.getByRole('button', { name: 'Mes anterior' })
const next = () => screen.getByRole('button', { name: 'Mes siguiente' })
const monthTitle = (name: string) => screen.findByRole('heading', { level: 2, name })
/** What a row says, seen or heard: it has no label of its own. */
const textOf = (row: HTMLElement) => row.textContent?.replace(/\s+/g, ' ').trim()
const rows = () => within(screen.getByRole('list')).getAllByRole('link').map(textOf)

/** What a screen reader hears: the polite live region. */
const live = () => document.querySelector('p[aria-live="polite"]')?.textContent

const section = (name: string) => screen.getByRole('region', { name })

/** A change of the list that waits to be sent. */
function wait(id = 'pan') {
  act(() => {
    useList.setState(({ queue }) => ({
      queue: [...queue, { seq: queue.length + 1, op: { kind: 'remove', id } }],
    }))
  })
}

/** The app goes to the background, or comes back. */
function show(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

/** What the browser says of the network. */
function network(state: 'online' | 'offline') {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(state === 'online')
  act(() => {
    window.dispatchEvent(new Event(state))
  })
}

beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn())
  useSession.setState({ status: 'authenticated' })
})

afterEach(() => {
  useSession.setState(session, true)
  useList.getState().reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the month', () => {
  it('opens in the current one, the most bought first, with how often or when', async () => {
    const { location, user, asked } = setup()
    expect(await monthTitle('Diciembre 2026')).toBeInTheDocument()
    expect(asked()).toEqual(['/api/purchases'])
    // One of each.
    expect(await screen.findByText('1 producto · 1 compra')).toBeInTheDocument()
    expect(rows()).toEqual(['Pan 1 vez, última vez: 2 de diciembre'])

    await user.click(previous())
    expect(location.history.at(-1)).toBe('/historial?mes=2026-11')
    expect(await screen.findByText('2 productos · 9 compras')).toBeInTheDocument()
    expect(rows()).toEqual([
      'Leche 6 veces, cada 5 días',
      // Of that month, not of all the history.
      'Café 3 veces, la última, el 3 de noviembre',
    ])
    expect(live()).toBe('Noviembre 2026: 2 productos y 9 compras')
    const bars = document.querySelectorAll<HTMLElement>('li [aria-hidden="true"] > span')
    expect([...bars].map((bar) => bar.style.width)).toEqual(['100%', '50%'])
  })

  it('goes from month to month, between the first purchase and the current one', async () => {
    const { location, user } = setup('/historial?mes=2026-11')
    await screen.findByText('2 productos · 9 compras')
    expect(previous()).toHaveAttribute('aria-disabled', 'false')

    await user.click(next())
    // The current one has no month in its address: tomorrow it can be another.
    expect(location.history.at(-1)).toBe('/historial')
    await screen.findByText('1 producto · 1 compra')
    expect(next()).toHaveAttribute('aria-disabled', 'true')
    // The arrow just used keeps the focus, and does nothing.
    expect(next()).toHaveFocus()
    await user.click(next())
    expect(location.history).toHaveLength(2)

    await user.click(previous())
    await user.click(previous())
    expect(await monthTitle('Octubre 2026')).toBeInTheDocument()
    expect(await screen.findByText('No hay compras en octubre de 2026.')).toBeInTheDocument()
    expect(live()).toBe('Octubre 2026: sin compras')
    expect(previous()).toHaveAttribute('aria-disabled', 'true')
    expect(next()).toHaveAttribute('aria-disabled', 'false')
  })

  it('keeps the month before in its place while another one comes', async () => {
    const slow = later()
    const { user } = setup('/historial?mes=2026-11', {
      'GET /api/purchases': (init, url) =>
        params(url).has('month') ? months(init, url) : slow.response,
    })
    await screen.findByText('2 productos · 9 compras')
    await user.click(next())
    expect(await monthTitle('Diciembre 2026')).toBeInTheDocument()
    const kept = screen.getByText('2 productos · 9 compras')
    expect(kept.closest('[aria-busy="true"]')).not.toBeNull()
    // Nothing is said until it is known.
    expect(live()).toBe('')

    slow.answer(december)
    const arrived = await screen.findByText('1 producto · 1 compra')
    expect(arrived.closest('[aria-busy="true"]')).toBeNull()
  })

  it('a late answer does not take the place of the month asked for after it', async () => {
    const slow = later()
    const { user } = setup('/historial', {
      'GET /api/purchases': (init, url) =>
        params(url).get('month') === '2026-11' ? slow.response : months(init, url),
    })
    await screen.findByText('1 producto · 1 compra')
    await user.click(previous())
    await user.click(previous())
    expect(await screen.findByText('No hay compras en octubre de 2026.')).toBeInTheDocument()

    await act(async () => slow.answer(november))
    expect(await monthTitle('Octubre 2026')).toBeInTheDocument()
    expect(screen.getByText('No hay compras en octubre de 2026.')).toBeInTheDocument()
    expect(screen.queryByText('2 productos · 9 compras')).not.toBeInTheDocument()
  })

  it('shows the first 10, and all of them with «Ver los N»', async () => {
    const many = Array.from({ length: 12 }, (_, i) => product(`Producto ${i + 1}`, 20 - i))
    const { location, user } = setup('/historial', {
      'GET /api/purchases': () => jsonResponse(monthOfHistory('2026-12', many)),
      'GET /api/purchases/product': () => jsonResponse(detail()),
    })
    await user.click(await screen.findByRole('button', { name: 'Ver los 12' }))
    expect(rows()).toHaveLength(12)
    expect(screen.queryByRole('button', { name: 'Ver los 12' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /^Producto 11 / })).toHaveFocus()

    // Back from one of the last ones, it still is there.
    await user.click(screen.getByRole('link', { name: /^Producto 12 / }))
    await screen.findByText(/No hay compras de/)
    act(() => location.navigate('/historial'))
    expect(screen.getByRole('link', { name: /^Producto 12 / })).toHaveFocus()
  })

  it('does not offer to see all of them when they fit', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => product(`Producto ${i + 1}`, 20 - i))
    setup('/historial', {
      'GET /api/purchases': () => jsonResponse(monthOfHistory('2026-12', ten)),
    })
    await screen.findByText(/^10 productos/)
    expect(rows()).toHaveLength(10)
    expect(screen.queryByRole('button', { name: /Ver los/ })).not.toBeInTheDocument()
  })

  it.each(['ayer', '2026-13', '2027-01', '2026-09'])(
    'goes to the current one when the address says «%s»',
    async (month) => {
      setup(`/historial?mes=${month}`)
      expect(await screen.findByText('1 producto · 1 compra')).toBeInTheDocument()
      expect(await monthTitle('Diciembre 2026')).toBeInTheDocument()
    },
  )

  it('says so when there is nothing this month yet', async () => {
    setup('/historial', {
      'GET /api/purchases': () => jsonResponse(monthOfHistory('2026-12')),
    })
    expect(await screen.findByText('Todavía no hay compras este mes.')).toBeInTheDocument()
    expect(previous()).toHaveAttribute('aria-disabled', 'false')
  })

  it('explains what will be here when there is no history', async () => {
    setup('/historial', {
      'GET /api/purchases': () => jsonResponse(monthOfHistory('2026-12', [], { firstMonth: null })),
    })
    expect(await screen.findByRole('heading', { name: 'Todavía no hay historial' })).toBeVisible()
    expect(screen.getByText(/Lo que marques como comprado en la lista/)).toBeInTheDocument()
    // Nothing to go through nor to look for.
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('reads the times apart from the number, and says what «cada cuánto» counts', async () => {
    const { user } = setup()
    await screen.findByText('1 producto · 1 compra')
    // Without any average there is nothing to explain.
    const note = '«Cada cuántos días» es el promedio de los últimos 12 meses hasta hoy.'
    expect(screen.queryByText(note)).not.toBeInTheDocument()

    await user.click(previous())
    expect(await screen.findByText(note)).toBeInTheDocument()
    // «2veces» is what is heard when the space is inside what is hidden.
    const heard = within(screen.getByRole('list')).getAllByText('veces,')
    expect(heard.map((word) => [word.previousSibling?.textContent, word.textContent])).toEqual([
      [' ', 'veces,'],
      [' ', 'veces,'],
    ])
  })

  it('while another month comes, keeps the one on screen and not the last that arrived', async () => {
    const slow = later()
    const { location, user } = setup('/historial', {
      'GET /api/purchases': (init, url) =>
        params(url).get('month') === '2026-10' ? slow.response : months(init, url),
    })
    await screen.findByText('1 producto · 1 compra')
    await user.click(previous())
    await screen.findByText('2 productos · 9 compras')
    // December, at once, and on to October before it is answered again.
    act(() => location.navigate('/historial'))
    expect(screen.getByText('1 producto · 1 compra')).toBeInTheDocument()
    act(() => location.navigate('/historial?mes=2026-10'))
    expect(screen.getByText('1 producto · 1 compra')).toBeInTheDocument()
    expect(screen.queryByText('2 productos · 9 compras')).not.toBeInTheDocument()
  })

  it('never has the name of one month with the figures of another', async () => {
    // The app stays open, and in the meantime January comes.
    const january = { currentMonth: '2027-01' }
    const slow = later()
    let opened = false
    const { location, user } = setup('/historial', {
      'GET /api/purchases': (_init, url) => {
        if (params(url).has('month')) return jsonResponse({ ...november, ...january })
        if (opened) return slow.response
        opened = true
        return jsonResponse(december)
      },
    })
    await screen.findByText('1 producto · 1 compra')
    await user.click(previous())
    await screen.findByText('2 productos · 9 compras')
    act(() => location.navigate('/historial'))
    expect(screen.getByText('1 producto · 1 compra')).toBeInTheDocument()
    expect(await monthTitle('Diciembre 2026')).toBeInTheDocument()

    await act(async () => slow.answer(monthOfHistory('2027-01', [], january)))
    expect(await monthTitle('Enero 2027')).toBeInTheDocument()
    expect(screen.getByText('Todavía no hay compras este mes.')).toBeInTheDocument()
  })
})

describe('with changes of the list still to be sent', () => {
  const nothing = monthOfHistory('2026-12', [], { firstMonth: null })
  const noHistory = () => screen.queryByRole('heading', { name: 'Todavía no hay historial' })

  it('says how many, as the list does, and asks again when they have been sent', async () => {
    const sending = later()
    let answer = monthOfHistory('2026-12')
    setup('/historial', {
      'GET /api/purchases': () => jsonResponse(answer),
      'DELETE /api/items/:id': async () => (await sending.response).clone(),
    })
    await screen.findByText('Todavía no hay compras este mes.')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()

    wait()
    expect(screen.getByRole('status')).toHaveTextContent('Enviando…')
    network('offline')
    expect(screen.getByRole('status')).toHaveTextContent('Sin conexión · 1 cambio por enviar')
    wait('leche')
    expect(screen.getByRole('status')).toHaveTextContent('Sin conexión · 2 cambios por enviar')

    network('online')
    expect(screen.getByRole('status')).toHaveTextContent('Enviando…')
    answer = december
    sending.answer({ revision: 1 })
    expect(await screen.findByText('1 producto · 1 compra')).toBeInTheDocument()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('does not say that there is nothing until what they bring is known', async () => {
    const sending = later()
    const slow = later()
    let sent = false
    setup('/historial', {
      'GET /api/purchases': () => (sent ? slow.response : jsonResponse(nothing)),
      'DELETE /api/items/:id': () => sending.response,
    })
    wait()
    expect(
      await screen.findByText(
        'Todavía no hay compras este mes, sin contar lo que falta por enviar.',
      ),
    ).toBeInTheDocument()
    expect(live()).toBe('Diciembre 2026: sin compras, sin contar lo que falta por enviar')
    expect(noHistory()).not.toBeInTheDocument()

    // Sent, and the answer on screen is from before: it does not count any more.
    sent = true
    await act(async () => sending.answer({ revision: 1 }))
    await waitFor(() => expect(useList.getState().queue).toEqual([]))
    expect(noHistory()).not.toBeInTheDocument()
    expect(screen.queryByText(/no hay compras/)).not.toBeInTheDocument()
    expect(screen.getByText('Cargando el historial…')).toBeInTheDocument()

    await act(async () => slow.answer(nothing))
    expect(noHistory()).toBeInTheDocument()
  })

  it('leaves the figures without them only while the new ones come', async () => {
    const sending = later()
    let lose = () => {}
    const lost = new Promise<Response>((_, reject) => {
      lose = () => reject(new TypeError('Failed to fetch'))
    })
    let sent = false
    const { user, asked } = setup('/historial', {
      'GET /api/purchases': (init, url) => (sent ? lost : months(init, url)),
      'DELETE /api/items/:id': () => sending.response,
    })
    wait()
    await screen.findByText('1 producto · 1 compra')
    sent = true
    await act(async () => sending.answer({ revision: 1 }))
    await waitFor(() => expect(asked()).toHaveLength(2))
    const figures = screen.getByText('1 producto · 1 compra')
    expect(figures.closest('[aria-busy="true"]')).toBeNull()

    // They do not come: these are known to be old.
    await act(async () => lose())
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión')
    expect(screen.queryByText('1 producto · 1 compra')).not.toBeInTheDocument()
    sent = false
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByText('1 producto · 1 compra')).toBeInTheDocument()
  })
})

describe('coming back', () => {
  it('asks again for what is on screen when the app is back in view, without a flicker', async () => {
    let answer: Response | Promise<Response> = jsonResponse(december)
    const { asked } = setup('/historial', { 'GET /api/purchases': () => answer })
    await screen.findByText('1 producto · 1 compra')
    const row = screen.getByRole('link', { name: /^Pan / })
    show('hidden')
    expect(asked()).toHaveLength(1)

    const slow = later()
    answer = slow.response
    show('visible')
    expect(asked()).toHaveLength(2)
    expect(row).toBeInTheDocument()
    expect(row.closest('[aria-busy="true"]')).toBeNull()
    expect(screen.queryByText('Cargando el historial…')).not.toBeInTheDocument()
    await act(async () => slow.answer(monthOfHistory('2026-12', [product('Pan', 2)])))
    expect(screen.getByText('1 producto · 2 compras')).toBeInTheDocument()
    // The same row: the focus on it would not be lost.
    expect(row).toHaveTextContent('2 veces')
  })

  it('keeps what is on screen if it cannot be asked again', async () => {
    let down = false
    const { asked } = setup('/historial', {
      'GET /api/purchases': (init, url) => (down ? offline(init, url) : months(init, url)),
    })
    await screen.findByText('1 producto · 1 compra')
    down = true
    show('visible')
    await waitFor(() => expect(asked()).toHaveLength(2))
    await act(async () => {})
    expect(screen.getByText('1 producto · 1 compra')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(['/historial', '/historial?producto=Leche'])(
    'recovers on its own when the signal is back, in %s',
    async (path) => {
      let down = true
      const lost =
        (answer: Handler): Handler =>
        (init, url) =>
          (down ? offline : answer)(init, url)
      setup(path, {
        'GET /api/purchases': lost(months),
        'GET /api/purchases/product': lost(() => jsonResponse(milk)),
      })
      network('offline')
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Sin conexión')
      // Back in the app, but still without signal: the notice stays as it was.
      show('visible')
      expect(alert).toBeInTheDocument()
      await act(async () => {})
      expect(alert).toBeInTheDocument()

      down = false
      network('online')
      await waitFor(() => expect(alert).not.toBeInTheDocument())
      expect(live()).toMatch(/^(Diciembre 2026: 1 producto|En total, 14 veces)/)
    },
  )

  it('does not ask while the session is over', async () => {
    const { asked } = setup()
    await screen.findByText('1 producto · 1 compra')
    act(() => useSession.setState({ status: 'expired' }))
    show('visible')
    expect(asked()).toHaveLength(1)
  })
})

describe('a product', () => {
  it('opens from its row, and goes back to the month and to the row', async () => {
    const { location, user, asked } = setup('/historial?mes=2026-11')
    await user.click(await screen.findByRole('link', { name: /^Leche / }))
    expect(location.history.at(-1)).toBe('/historial?producto=Leche&mes=2026-11')
    expect(asked().at(-1)).toBe('/api/purchases/product?name=Leche')
    const title = screen.getByRole('heading', { level: 1, name: 'Leche' })
    expect(title).toHaveFocus()
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0)
    expect(document.title).toBe('Leche · Historial · Compras')

    const total = await screen.findByRole('region', { name: 'En total' })
    expect(within(total).getByText('14 veces')).toBeInTheDocument()
    expect(within(total).getByText('cada 5 días')).toBeInTheDocument()
    expect(within(total).getByText('20 de diciembre')).toBeInTheDocument()
    expect(screen.getByText('Dairy')).toBeInTheDocument()
    expect(live()).toBe('En total, 14 veces')

    // The last month first, the empty ones too.
    const inMonths = within(section('Veces por mes')).getAllByRole('listitem')
    expect(inMonths).toHaveLength(12)
    expect(inMonths.slice(0, 3).map((row) => row.textContent)).toEqual([
      'Diciembre 2026 3',
      'Noviembre 2026 6',
      'Octubre 2026 0',
    ])
    // The year, only when it is another one.
    const purchases = within(section('Cada compra')).getAllByRole('listitem')
    expect(purchases.map((row) => row.textContent?.trim())).toEqual([
      '20 de diciembre  1 galón',
      '28 de diciembre de 2025',
    ])

    await user.click(screen.getByRole('link', { name: 'Noviembre 2026' }))
    expect(location.history.at(-1)).toBe('/historial?mes=2026-11')
    // At once: what was there is kept.
    expect(screen.getByRole('link', { name: /^Leche / })).toHaveFocus()
  })

  it('opens from its address, and goes back to the current month', async () => {
    const { user, location, asked } = setup('/historial?producto=half+%26+half')
    await screen.findByRole('region', { name: 'En total' })
    expect(asked()).toEqual(['/api/purchases/product?name=Half+%26+half'])
    await user.click(screen.getByRole('link', { name: 'Historial' }))
    expect(location.history.at(-1)).toBe('/historial')
    // The row is not there to go back to: the title.
    expect(screen.getByRole('heading', { level: 1, name: 'Historial' })).toHaveFocus()
    expect(await monthTitle('Diciembre 2026')).toBeInTheDocument()
  })

  it('says why there is no average, and how many purchases are not shown', async () => {
    setup('/historial?producto=Leche', {
      'GET /api/purchases/product': () => jsonResponse({ ...milk, times: 340, everyDays: null }),
    })
    expect(
      await screen.findByText(
        'Sin promedio: hacen falta compras en 3 días distintos de los últimos 12 meses.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('Son las últimas 2 de 340 compras.')).toBeInTheDocument()
  })

  it('has no months when its only purchase is from a day still to come here', async () => {
    // Bought in Tokyo, already tomorrow, and seen back home: its month has not started.
    setup('/historial?producto=Leche', {
      'GET /api/purchases/product': () => jsonResponse({ ...milk, months: [] }),
    })
    expect(await screen.findByRole('region', { name: 'Cada compra' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Veces por mes' })).not.toBeInTheDocument()
  })

  it('says so when it was never bought', async () => {
    setup('/historial?producto=caviar', {
      'GET /api/purchases/product': () => jsonResponse(detail()),
    })
    expect(
      await screen.findByRole('heading', { name: 'No hay compras de «Caviar»' }),
    ).toBeInTheDocument()
  })
})

describe('the search', () => {
  const field = () => screen.getByRole('textbox', { name: 'Buscar un producto' })

  it('adds up several names, says which, and opens each one', async () => {
    const both = detail({
      products: [
        product('Mantequilla', 4, { section: 'dairy', everyDays: 14, lastBoughtOn: '2026-12-01' }),
        product('Mantequilla de maní', 1, { lastBoughtOn: '2025-12-30' }),
      ],
      times: 5,
      everyDays: 12,
      lastBoughtOn: '2026-12-01',
      purchases: [
        { name: 'Mantequilla', quantity: '', boughtOn: '2026-12-01' },
        { name: 'Mantequilla de maní', quantity: '1 bote', boughtOn: '2025-12-30' },
      ],
    })
    const { location, user, asked } = setup('/historial?mes=2026-11', {
      'GET /api/purchases/product': () => jsonResponse(both),
    })
    await screen.findByText('2 productos · 9 compras')
    await user.type(field(), '  mantequilla {Enter}')
    expect(location.history.at(-1)).toBe('/historial?buscar=mantequilla&mes=2026-11')
    expect(asked().at(-1)).toBe('/api/purchases/product?search=mantequilla')
    expect(screen.getByRole('heading', { level: 1, name: '«mantequilla»' })).toHaveFocus()
    expect(field()).toHaveValue('mantequilla')

    expect(await screen.findByText('2 productos con esa búsqueda')).toBeInTheDocument()
    const total = section('En total, todos juntos')
    expect(within(total).getByText('5 veces')).toBeInTheDocument()
    expect(within(total).getByText('cada 12 días')).toBeInTheDocument()
    expect(within(total).getByText(/Estas cifras son de los 2 productos juntos/)).toBeVisible()
    expect(within(section('Uno por uno')).getAllByRole('link').map(textOf)).toEqual([
      // The comma is only heard: a pause between the day and the times.
      'Mantequilla cada 14 días · última vez: 1 de diciembre, 4 veces',
      'Mantequilla de maní última vez: 30 de diciembre de 2025, 1 vez',
    ])
    // Each purchase says of which one it is.
    expect(within(section('Cada compra')).getByText('Mantequilla de maní')).toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: /^Mantequilla de maní / }))
    expect(location.history.at(-1)).toBe('/historial?producto=Mantequilla+de+man%C3%AD&mes=2026-11')
    expect(asked().at(-1)).toBe('/api/purchases/product?name=Mantequilla+de+man%C3%AD')
  })

  it('with only one name, says which one it is', async () => {
    const { user } = setup()
    await screen.findByText('1 producto · 1 compra')
    await user.type(field(), 'leche')
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    expect(await screen.findByText('Leche · Dairy')).toBeInTheDocument()
    expect(section('En total')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Uno por uno' })).not.toBeInTheDocument()
  })

  it('says so when no name has the word', async () => {
    setup('/historial?buscar=caviar', {
      'GET /api/purchases/product': () => jsonResponse(detail()),
    })
    expect(
      await screen.findByRole('heading', { name: 'No hay compras con «caviar»' }),
    ).toBeInTheDocument()
    expect(live()).toBe('Sin resultados')
    // Another word can be tried right there.
    expect(field()).toHaveValue('caviar')
  })

  it('does not send a text without letters or digits', async () => {
    const { location, user } = setup()
    await screen.findByText('1 producto · 1 compra')
    await user.type(field(), '¿?{Enter}')
    expect(screen.getByRole('alert')).toHaveTextContent('Escribe alguna letra o número.')
    expect(field()).toHaveFocus()
    expect(location.history).toHaveLength(1)
    await user.type(field(), 'x')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not leave its text nor its error behind when a product is opened', async () => {
    const { location, user } = setup()
    await user.type(field(), '¿?{Enter}')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await user.click(await screen.findByRole('link', { name: /^Pan / }))
    expect(location.history.at(-1)).toBe('/historial?producto=Pan')
    expect(field()).toHaveValue('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('when it cannot be loaded', () => {
  it('says that it needs signal, that the list does not, and retries', async () => {
    let online = false
    const { user } = setup('/historial', {
      'GET /api/purchases': (init, url) => (online ? months(init, url) : offline(init, url)),
    })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Sin conexión')
    expect(alert).toHaveTextContent(
      'El historial necesita señal. La lista sigue funcionando sin ella.',
    )
    online = true
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
    expect(await screen.findByText('1 producto · 1 compra')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not show one month under the name of another', async () => {
    const { user } = setup('/historial', {
      'GET /api/purchases': (init, url) =>
        params(url).has('month') ? offline(init, url) : months(init, url),
    })
    await screen.findByText('1 producto · 1 compra')
    await user.click(previous())
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión')
    expect(await monthTitle('Noviembre 2026')).toBeInTheDocument()
    expect(screen.queryByText('1 producto · 1 compra')).not.toBeInTheDocument()
    // The way back is still there.
    await user.click(next())
    expect(await screen.findByText('1 producto · 1 compra')).toBeInTheDocument()
  })

  it('says another error in another way, also in a product', async () => {
    const { user, asked } = setup('/historial?producto=Leche', {
      'GET /api/purchases/product': () =>
        jsonResponse({ error: 'Algo falló.', code: 'server_error' }, 500),
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar el historial.')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(asked()).toHaveLength(2))
  })

  it('asks again after the session ended and came back', async () => {
    let ended = true
    const { asked } = setup('/historial', {
      'GET /api/purchases': (init, url) =>
        ended
          ? jsonResponse({ error: 'Necesitas entrar de nuevo.', code: 'unauthorized' }, 401)
          : months(init, url),
    })
    await waitFor(() => expect(asked()).toHaveLength(1))
    act(() => useSession.setState({ status: 'expired' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    ended = false
    act(() => useSession.setState({ status: 'authenticated' }))
    expect(await screen.findByText('1 producto · 1 compra')).toBeInTheDocument()
  })
})
