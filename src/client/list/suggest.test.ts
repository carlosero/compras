import { describe, expect, it } from 'vitest'
import type { Item } from '../../shared/item'
import type { Product } from '../../shared/products'
import { MAX_SUGGESTIONS, suggest } from './suggest'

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
  product('Leche', { section: 'dairy', timesAdded: 5, lastAddedAt: '2026-12-04T10:00:00.000Z' }),
  product('Café con leche', { timesAdded: 5, lastAddedAt: '2026-12-05T10:00:00.000Z' }),
  product('Lechuga', { section: 'produce', timesAdded: 2 }),
  product('Plátanos', { section: 'produce', timesAdded: 9 }),
  product('Pan', { timesAdded: 3 }),
  product('Leche de almendra', { section: 'dairy' }),
]

const names = (text: string, products = PRODUCTS, items: Item[] = []) =>
  suggest(text, products, items).options.map((option) => option.name)

describe('suggest', () => {
  it('finds names that start like the text at any of their words', () => {
    // The most added first; between equals, the most recent.
    expect(names('le')).toEqual(['Café con leche', 'Leche', 'Lechuga', 'Leche de almendra'])
    expect(names('leche d')).toEqual(['Leche de almendra'])
    expect(names('almen')).toEqual(['Leche de almendra'])
    // Not in the middle of a word.
    expect(names('che')).toEqual([])
  })

  it('ignores accents and capitals', () => {
    expect(names('PLAT')).toEqual(['Plátanos'])
    expect(names('cafe')).toEqual(['Café con leche'])
    expect(names('  Lé ')).toEqual(names('le'))
  })

  it('gives the section, and says what is already pending', () => {
    const items = [item('leches'), item('Pan', { boughtAt: T0 })]
    expect(suggest('le', PRODUCTS, items).options.slice(0, 2)).toEqual([
      { name: 'Café con leche', section: 'aisles', onList: false },
      { name: 'Leche', section: 'dairy', onList: true },
    ])
    // Bought is not pending.
    expect(suggest('pa', PRODUCTS, items).options).toEqual([
      { name: 'Pan', section: 'aisles', onList: false },
    ])
  })

  it('keeps the quantity typed before the name', () => {
    expect(suggest('2 pla', PRODUCTS, [])).toMatchObject({
      quantity: '2',
      options: [{ name: 'Plátanos' }],
    })
    expect(suggest('1 galón de le', PRODUCTS, []).quantity).toBe('1 galón')
    expect(suggest('1,5 kg de pa', PRODUCTS, [])).toMatchObject({
      quantity: '1,5 kg',
      options: [{ name: 'Pan' }],
    })
  })

  it(`shows ${MAX_SUGGESTIONS} at most`, () => {
    const many = Array.from({ length: 20 }, (_, i) => product(`Cosa ${i}`, { timesAdded: i }))
    expect(names('cosa', many)).toEqual(
      Array.from({ length: MAX_SUGGESTIONS }, (_, i) => `Cosa ${19 - i}`),
    )
  })

  it('says nothing for several entries, a bare quantity or nothing at all', () => {
    expect(names('pan, le')).toEqual([])
    expect(names('pan\nle')).toEqual([])
    expect(names('le,')).toEqual([])
    expect(names('2')).toEqual([])
    expect(names('')).toEqual([])
    expect(names('¡!')).toEqual([])
    expect(names('le', [])).toEqual([])
  })
})
