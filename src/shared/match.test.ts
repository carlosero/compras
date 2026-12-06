import { describe, expect, it } from 'vitest'
import type { Item } from './item'
import { findItem, findSection } from './match'

let next = 0
function item(name: string): Item {
  next += 1
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    name,
    quantity: '',
    section: 'aisles',
    boughtAt: null,
    createdAt: '2026-12-05T12:00:00.000Z',
    updatedAt: '2026-12-05T12:00:00.000Z',
  }
}

const names = (match: ReturnType<typeof findItem>) =>
  match.kind === 'found'
    ? match.item.name
    : match.kind === 'ambiguous'
      ? match.candidates.map((candidate) => candidate.name)
      : null

describe('findItem: what a name given by Claude means in the list', () => {
  const leche = item('Leche')
  const platanos = item('Plátanos')
  const cilantro = item('Cilantro fresco')
  const almendra = item('Leche de almendra')
  const oaxaca = item('Queso Oaxaca')
  const panela = item('Queso panela')
  const list = [leche, platanos, cilantro, almendra, oaxaca, panela]

  it('finds the same name whatever its capitals, accents or plural', () => {
    expect(names(findItem(list, 'leche'))).toBe('Leche')
    expect(names(findItem(list, '  LECHES '))).toBe('Leche')
    expect(names(findItem(list, 'platano'))).toBe('Plátanos')
    expect(names(findItem(list, 'leche de almendras'))).toBe('Leche de almendra')
  })

  it('finds an item by its id too', () => {
    expect(findItem(list, cilantro.id)).toEqual({ kind: 'found', item: cilantro })
    expect(findItem(list, cilantro.id.toUpperCase())).toEqual({ kind: 'found', item: cilantro })
  })

  it('takes part of a name when only one item has it', () => {
    expect(names(findItem(list, 'cilantro'))).toBe('Cilantro fresco')
    expect(names(findItem(list, 'almendra leche'))).toBe('Leche de almendra')
  })

  it('does not choose when the name fits several, and says which', () => {
    expect(findItem(list, 'queso')).toEqual({ kind: 'ambiguous', candidates: [oaxaca, panela] })
  })

  it('prefers the item with exactly that name over the ones that contain it', () => {
    expect(names(findItem([...list, item('Queso')], 'quesos'))).toBe('Queso')
    // «Leche» is in the list: «Leche de almendra» does not make it ambiguous.
    expect(names(findItem(list, 'Leche'))).toBe('Leche')
  })

  it('says when nothing fits', () => {
    expect(findItem(list, 'mantequilla')).toEqual({ kind: 'not_found' })
    expect(findItem(list, 'queso manchego')).toEqual({ kind: 'not_found' })
    expect(findItem(list, '')).toEqual({ kind: 'not_found' })
    expect(findItem(list, ' ¡! ')).toEqual({ kind: 'not_found' })
    expect(findItem([], 'leche')).toEqual({ kind: 'not_found' })
  })
})

describe('findSection: a section by its id or its label', () => {
  it('takes either, in any case, singular or plural', () => {
    expect(findSection('Carnes')).toBe('meat')
    expect(findSection('carne')).toBe('meat')
    expect(findSection('MEAT')).toBe('meat')
    expect(findSection(' dairy ')).toBe('dairy')
    expect(findSection('Produce')).toBe('produce')
    expect(findSection('pasillo')).toBe('aisles')
    expect(findSection('aisles')).toBe('aisles')
  })

  it('knows no other names', () => {
    expect(findSection('Lácteos')).toBeNull()
    expect(findSection('')).toBeNull()
    expect(findSection('frutas')).toBeNull()
  })
})
