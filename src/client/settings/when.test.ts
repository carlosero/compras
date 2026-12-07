import { describe, expect, it } from 'vitest'
import { connectedSince, createdOn, usedAgo, usedAgoFeminine } from './when'

// Local time: the tests build the dates the same way the screen reads them.
const NOW = new Date(2026, 11, 6, 18, 30).getTime()
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe('when a token was made and used', () => {
  it('says the day it was made, with the year only when it is another one', () => {
    expect(createdOn(new Date(2026, 11, 5, 9).toISOString(), NOW)).toBe('Creado el 5 dic.')
    expect(createdOn(new Date(2026, 8, 30).toISOString(), NOW)).toBe('Creado el 30 sept.')
    expect(createdOn(new Date(2025, 0, 2).toISOString(), NOW)).toBe('Creado el 2 ene. de 2025')
  })

  it('says how long ago it was used, or that it was not', () => {
    expect(usedAgo(null, NOW)).toBe('sin usar')
    expect(usedAgo(ago(20_000), NOW)).toBe('usado hace un momento')
    expect(usedAgo(ago(3 * MINUTE), NOW)).toBe('usado hace 3 min')
    expect(usedAgo(ago(2 * HOUR + 10 * MINUTE), NOW)).toBe('usado hace 2 h')
    expect(usedAgo(ago(DAY + HOUR), NOW)).toBe('usado hace 1 día')
    expect(usedAgo(ago(12 * DAY), NOW)).toBe('usado hace 12 días')
    expect(usedAgo(new Date(2026, 9, 3).toISOString(), NOW)).toBe('usado el 3 oct.')
  })

  it('takes a clock a little ahead as just now', () => {
    expect(usedAgo(ago(-5_000), NOW)).toBe('usado hace un momento')
  })
})

describe('when an app was connected and used', () => {
  it('says since when it is connected', () => {
    expect(connectedSince(new Date(2026, 11, 5, 9).toISOString(), NOW)).toBe('Desde el 5 dic.')
    expect(connectedSince(new Date(2025, 10, 20).toISOString(), NOW)).toBe(
      'Desde el 20 nov. de 2025',
    )
  })

  it('says how long ago it was used, in the feminine (la app)', () => {
    expect(usedAgoFeminine(null, NOW)).toBe('sin usar')
    expect(usedAgoFeminine(ago(20_000), NOW)).toBe('usada hace un momento')
    expect(usedAgoFeminine(ago(3 * MINUTE), NOW)).toBe('usada hace 3 min')
    expect(usedAgoFeminine(ago(5 * HOUR), NOW)).toBe('usada hace 5 h')
    expect(usedAgoFeminine(ago(DAY), NOW)).toBe('usada hace 1 día')
    expect(usedAgoFeminine(new Date(2026, 9, 3).toISOString(), NOW)).toBe('usada el 3 oct.')
  })
})
