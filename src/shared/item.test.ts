import { describe, expect, it } from 'vitest'
import {
  addItemsBodySchema,
  clearListBodySchema,
  compareByArrival,
  type Item,
  planAdd,
  updateItemBodySchema,
} from './item'
import { DEFAULT_SECTION, isSectionId, SECTIONS, sectionLabel } from './sections'

const UUID = '6f1c2a54-6d3e-4f0b-9a57-2f3f7b1e9c10'

describe('sections', () => {
  it('follow the store: Produce, Dairy, Carnes, Pasillos', () => {
    expect(SECTIONS.map((s) => s.label)).toEqual(['Produce', 'Dairy', 'Carnes', 'Pasillos'])
    expect(DEFAULT_SECTION).toBe('aisles')
    expect(sectionLabel('meat')).toBe('Carnes')
    expect(isSectionId('dairy')).toBe(true)
    expect(isSectionId('Dairy')).toBe(false)
  })
})

describe('addItemsBodySchema', () => {
  it('cleans names and quantities', () => {
    const body = addItemsBodySchema.parse({
      items: [{ id: UUID, name: '  leche   de almendra ', quantity: ' 1   galón ' }],
    })
    expect(body.items[0]).toEqual({ id: UUID, name: 'Leche de almendra', quantity: '1 galón' })
  })

  it('accepts 1 to 50 items', () => {
    expect(addItemsBodySchema.safeParse({ items: [] }).success).toBe(false)
    const fifty = Array.from({ length: 50 }, (_, i) => ({ name: `Cosa ${i}` }))
    expect(addItemsBodySchema.safeParse({ items: fifty }).success).toBe(true)
    expect(addItemsBodySchema.safeParse({ items: [...fifty, { name: 'Una más' }] }).success).toBe(
      false,
    )
  })

  it.each([
    ['an empty name', { name: '   ' }],
    ['a name without letters or digits', { name: '¡¡!!' }],
    ['a name over 80 characters', { name: 'a'.repeat(81) }],
    ['a quantity over 30 characters', { name: 'Pan', quantity: '9'.repeat(31) }],
    ['NUL in the name', { name: 'Le\u0000che' }],
    ['NUL in the quantity', { name: 'Leche', quantity: '1\u0000' }],
    ['an unknown section', { name: 'Leche', section: 'Dairy' }],
    ['an id that is not a uuid', { id: '123', name: 'Leche' }],
    ['a date that is not ISO 8601', { name: 'Leche', createdAt: 'ayer' }],
  ])('rejects %s', (_, item) => {
    expect(addItemsBodySchema.safeParse({ items: [item] }).success).toBe(false)
  })

  it('has messages in Spanish', () => {
    const result = addItemsBodySchema.safeParse({ items: [{ name: 'a'.repeat(81) }] })
    expect(result.error?.issues[0]?.message).toBe('El nombre puede tener como mucho 80 caracteres.')
  })
})

describe('updateItemBodySchema and clearListBodySchema', () => {
  it('accept partial changes and the two scopes', () => {
    expect(updateItemBodySchema.parse({ bought: true })).toEqual({ bought: true })
    expect(updateItemBodySchema.parse({ quantity: '' })).toEqual({ quantity: '' })
    expect(updateItemBodySchema.safeParse({ name: '' }).success).toBe(false)
    expect(clearListBodySchema.safeParse({ scope: 'bought' }).success).toBe(true)
    expect(clearListBodySchema.safeParse({ scope: 'todo' }).success).toBe(false)
  })

  it.each(['2026-12-01T01:30:00.000Z', '2026-11-30T20:30:00-05:00'])(
    'accept %s as when the change was made',
    (at) => {
      expect(updateItemBodySchema.parse({ bought: true, at })).toEqual({ bought: true, at })
    },
  )

  it('do not need when the change was made: an older app does not send it', () => {
    expect(updateItemBodySchema.parse({ bought: true })).not.toHaveProperty('at')
  })

  it.each(['ayer', '2026-11-30', '2026-11-30T20:30:00', ''])('reject «%s» as a date', (at) => {
    const result = updateItemBodySchema.safeParse({ bought: true, at })
    expect(result.error?.issues[0]?.message).toBe('La fecha no es válida.')
  })
})

describe('planAdd', () => {
  const pending = { quantity: '1 galón', boughtAt: null }
  const bought = { quantity: '1 galón', boughtAt: '2026-12-05T12:00:00.000Z' }

  it('brings a bought item back to pending, with the new quantity if any', () => {
    expect(planAdd(bought, '')).toEqual({ outcome: 'restored', quantity: '1 galón' })
    expect(planAdd(bought, '2')).toEqual({ outcome: 'restored', quantity: '2' })
  })

  it('only changes the quantity of a pending item', () => {
    expect(planAdd(pending, '2')).toEqual({ outcome: 'updated', quantity: '2' })
    expect(planAdd(pending, '1 galón')).toEqual({ outcome: 'unchanged', quantity: '1 galón' })
    expect(planAdd(pending, '')).toEqual({ outcome: 'unchanged', quantity: '1 galón' })
  })
})

describe('compareByArrival', () => {
  it('orders by creation, then by id', () => {
    const item = (id: string, createdAt: string): Item => ({
      id,
      name: id,
      quantity: '',
      section: 'aisles',
      boughtAt: null,
      createdAt,
      updatedAt: createdAt,
    })
    const items = [
      item('c', '2026-12-05T12:00:02.000Z'),
      item('b', '2026-12-05T12:00:01.000Z'),
      item('a', '2026-12-05T12:00:01.000Z'),
    ]
    expect(items.sort(compareByArrival).map((i) => i.id)).toEqual(['a', 'b', 'c'])
  })
})
