import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Item } from '../../shared/item'
import type { Product } from '../../shared/products'
import { AddForm } from './AddForm'

const T0 = '2026-12-01T12:00:00.000Z'

function product(name: string, extra: Partial<Product> = {}): Product {
  return { name, section: 'aisles', timesAdded: 1, lastAddedAt: T0, ...extra }
}

function item(name: string, extra: Partial<Item> = {}): Item {
  return {
    id: name,
    name,
    quantity: '',
    section: 'aisles',
    boughtAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...extra,
  }
}

const PRODUCTS = [
  product('Leche', { section: 'dairy', timesAdded: 5 }),
  product('Lechuga', { section: 'produce', timesAdded: 3 }),
  product('Café con leche', { timesAdded: 2 }),
  product('Plátanos', { section: 'produce' }),
]

function setup(items: Item[] = []) {
  const onAdd = vi.fn()
  const user = userEvent.setup()
  render(<AddForm onAdd={onAdd} products={PRODUCTS} items={items} />)
  const field = screen.getByRole('combobox', { name: 'Añadir a la lista' })
  return { onAdd, user, field }
}

/** The suggestions shown, as a screen reader says them. */
const shown = () =>
  screen.queryAllByRole('option').map((option) => option.getAttribute('aria-label'))

const listbox = () => screen.queryByRole('listbox', { name: 'Sugerencias' })

/** The suggestion chosen with the arrows, as the field announces it. */
function chosen(field: HTMLElement) {
  const id = field.getAttribute('aria-activedescendant')
  const option = id ? document.getElementById(id) : null
  const selected = screen
    .queryAllByRole('option')
    .filter((element) => element.getAttribute('aria-selected') === 'true')
  // Only the one the field points to is marked as chosen.
  expect(selected).toEqual(option ? [option] : [])
  return option?.getAttribute('aria-label') ?? null
}

describe('AddForm', () => {
  it('is a combobox that suggests what the list has had, with its section', async () => {
    const { user, field } = setup()
    expect(field).toHaveAttribute('aria-autocomplete', 'list')
    expect(field).toHaveAttribute('aria-expanded', 'false')
    expect(listbox()).toBeNull()

    await user.type(field, 'le')
    expect(field).toHaveAttribute('aria-expanded', 'true')
    expect(field).toHaveAttribute('aria-controls', listbox()?.id)
    expect(shown()).toEqual(['Leche, Dairy', 'Lechuga, Produce', 'Café con leche, Pasillos'])
    // Nothing chosen until the arrows move.
    expect(chosen(field)).toBeNull()

    await user.type(field, 'chu')
    expect(shown()).toEqual(['Lechuga, Produce'])
    await user.type(field, 'x')
    expect(shown()).toEqual([])
    expect(field).toHaveAttribute('aria-expanded', 'false')
  })

  it('moves with the arrows and adds the chosen one with Intro', async () => {
    const { onAdd, user, field } = setup()
    await user.type(field, 'le')

    await user.keyboard('{ArrowDown}')
    expect(chosen(field)).toBe('Leche, Dairy')
    await user.keyboard('{ArrowDown}')
    expect(chosen(field)).toBe('Lechuga, Produce')
    await user.keyboard('{ArrowUp}{ArrowUp}')
    // From the first one, up goes to the last one, and down comes back.
    expect(chosen(field)).toBe('Café con leche, Pasillos')
    await user.keyboard('{ArrowDown}')
    expect(chosen(field)).toBe('Leche, Dairy')
    await user.keyboard('{ArrowDown}')
    expect(field).toHaveValue('le')

    await user.keyboard('{Enter}')
    expect(onAdd).toHaveBeenCalledExactlyOnceWith([{ name: 'Lechuga', quantity: '' }])
    expect(field).toHaveValue('')
    expect(listbox()).toBeNull()
    expect(field).not.toHaveAttribute('aria-activedescendant')
  })

  it('adds what was typed when nothing is chosen', async () => {
    const { onAdd, user, field } = setup()
    await user.type(field, 'le{Enter}')
    expect(onAdd).toHaveBeenLastCalledWith('le')
    expect(field).toHaveValue('')

    // Several at once: no suggestions.
    await user.type(field, 'pan, le')
    expect(listbox()).toBeNull()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(onAdd).toHaveBeenLastCalledWith('pan, le')
  })

  it('keeps the quantity typed before the name', async () => {
    const { onAdd, user, field } = setup()
    await user.type(field, '1 galón de le{ArrowDown}{Enter}')
    expect(onAdd).toHaveBeenLastCalledWith([{ name: 'Leche', quantity: '1 galón' }])
  })

  it('closes with Esc until the text changes, and the arrow down opens it again', async () => {
    const { onAdd, user, field } = setup()
    await user.type(field, 'le{ArrowDown}{Escape}')
    expect(listbox()).toBeNull()
    expect(field).toHaveAttribute('aria-expanded', 'false')
    expect(field).toHaveValue('le')

    await user.keyboard('{ArrowDown}')
    expect(shown()).toHaveLength(3)
    expect(chosen(field)).toBe('Leche, Dairy')

    await user.keyboard('{Escape}')
    await user.type(field, 'c')
    expect(shown()).toEqual(['Leche, Dairy', 'Lechuga, Produce', 'Café con leche, Pasillos'])
    expect(chosen(field)).toBeNull()

    // Closed, Intro adds what was typed.
    await user.keyboard('{Escape}{Enter}')
    expect(onAdd).toHaveBeenLastCalledWith('lec')
  })

  it('adds the one clicked or tapped, and the field keeps the focus', async () => {
    const { onAdd, user, field } = setup()
    await user.type(field, '2 pl')
    await user.click(screen.getByRole('option', { name: 'Plátanos, Produce' }))
    expect(onAdd).toHaveBeenLastCalledWith([{ name: 'Plátanos', quantity: '2' }])
    expect(field).toHaveFocus()
    expect(field).toHaveValue('')
    expect(listbox()).toBeNull()
  })

  it('says which ones are already pending in the list', async () => {
    const { user, field } = setup([item('leche'), item('Lechuga', { boughtAt: T0 })])
    await user.type(field, 'le')
    expect(shown()).toEqual(['Leche, en la lista', 'Lechuga, Produce', 'Café con leche, Pasillos'])
    expect(screen.getByText('en la lista')).toBeVisible()
  })

  it('shows them only while the field has the focus', async () => {
    const { user, field } = setup()
    await user.type(field, 'le')
    await user.tab()
    expect(field).not.toHaveFocus()
    expect(listbox()).toBeNull()

    await user.click(field)
    expect(shown()).toHaveLength(3)
  })
})
