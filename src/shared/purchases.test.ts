import { describe, expect, it } from 'vitest'
import {
  addMonths,
  dayLabel,
  daySchema,
  everyDays,
  everyDaysLabel,
  MIN_DAYS_FOR_AVERAGE,
  monthLabel,
  monthOf,
  monthQuerySchema,
  monthSchema,
  periodOf,
  productQuerySchema,
  yearBefore,
} from './purchases'

describe('daySchema', () => {
  it.each(['2000-01-01', '2026-11-30', '2026-12-31', '2028-02-29', '2000-02-29', '2100-12-31'])(
    'takes %s',
    (day) => {
      expect(daySchema.parse(day)).toBe(day)
    },
  )

  it.each([
    ['a day that month does not have', '2026-02-30'],
    ['the 31st of a month of 30', '2026-11-31'],
    ['February 29 of a common year', '2026-02-29'],
    ['February 29 of 2100, which is not a leap year', '2100-02-29'],
    ['day 0', '2026-11-00'],
    ['day 32', '2026-12-32'],
    ['month 13', '2026-13-01'],
    ['month 0', '2026-00-10'],
    ['a year before 2000', '1999-12-31'],
    ['a year after 2100', '2101-01-01'],
    ['a month', '2026-11'],
    ['no zeros', '2026-1-5'],
    ['another order', '30-11-2026'],
    ['a time', '2026-11-30T00:00:00Z'],
    ['spaces', ' 2026-11-30'],
    ['a line break', '2026-11-30\n'],
    ['nothing', ''],
    ['a number', 20261130],
    ['null', null],
    ['a missing value', undefined],
  ])('does not take %s, and says it once', (_what, value) => {
    const messages = daySchema.safeParse(value).error?.issues.map((issue) => issue.message)
    expect(messages).toEqual(['El día no es válido: escríbelo como AAAA-MM-DD, entre 2000 y 2100.'])
  })
})

describe('monthSchema', () => {
  it.each(['2000-01', '2026-09', '2026-10', '2026-12', '2100-12'])('takes %s', (month) => {
    expect(monthSchema.parse(month)).toBe(month)
  })

  it.each([
    ['month 13', '2026-13'],
    ['month 0', '2026-00'],
    ['a year before 2000', '1999-12'],
    ['a year after 2100', '2101-01'],
    ['a day', '2026-11-30'],
    ['no zeros', '2026-1'],
    ['a line break', '2026-11\n'],
    ['nothing', ''],
    ['a number', 202611],
    ['a missing value', undefined],
  ])('does not take %s, and says it once', (_what, value) => {
    const messages = monthSchema.safeParse(value).error?.issues.map((issue) => issue.message)
    expect(messages).toEqual(['El mes no es válido: escríbelo como AAAA-MM, entre 2000 y 2100.'])
  })
})

describe('monthQuerySchema', () => {
  it('takes a month, or none for the current one', () => {
    expect(monthQuerySchema.parse({ month: '2026-11' })).toEqual({ month: '2026-11' })
    expect(monthQuerySchema.parse({})).toEqual({})
  })

  it.each(['2026-13', ''])('does not take «%s»', (month) => {
    const messages = monthQuerySchema.safeParse({ month }).error?.issues.map((i) => i.message)
    expect(messages).toEqual(['El mes no es válido: escríbelo como AAAA-MM, entre 2000 y 2100.'])
  })
})

describe('productQuerySchema', () => {
  const NO_WORDS = 'El texto necesita alguna letra o número.'
  const TOO_LONG = 'El texto puede tener como mucho 80 caracteres.'
  const ONLY_ONE = 'Indica un producto con «name» o un texto con «search», solo uno de los dos.'

  it.each([
    ['a name', { name: 'Café molido' }, { name: 'Café molido' }],
    ['a text', { search: 'café' }, { search: 'café' }],
    ['a number', { search: '7' }, { search: '7' }],
    ['80 characters', { name: 'a'.repeat(80) }, { name: 'a'.repeat(80) }],
    ['spaces that do not count', { search: `  a${' '.repeat(80)}b ` }, { search: 'a b' }],
  ])('takes %s', (_what, query, expected) => {
    // Strict: the one that was not asked for is not there, not even undefined.
    expect(productQuerySchema.parse(query)).toStrictEqual(expected)
  })

  it.each([
    ['none', {}, ONLY_ONE],
    ['both', { name: 'Café', search: 'café' }, ONLY_ONE],
    ['an empty name', { name: '' }, NO_WORDS],
    ['an empty text', { search: '' }, NO_WORDS],
    ['only spaces', { search: '   ' }, NO_WORDS],
    ['only signs', { name: '¿?' }, NO_WORDS],
    ['a name of 81 characters', { name: 'a'.repeat(81) }, TOO_LONG],
    ['a text of 81 characters', { search: 'a'.repeat(81) }, TOO_LONG],
    ['something that is not text', { name: 7 }, 'El texto no es válido.'],
  ])('does not take %s, and says it once', (_what, query, message) => {
    const messages = productQuerySchema.safeParse(query).error?.issues.map((i) => i.message)
    expect(messages).toEqual([message])
  })
})

describe('monthOf', () => {
  it('is the month of the first and of the last day', () => {
    expect(monthOf('2026-12-01')).toBe('2026-12')
    expect(monthOf('2026-12-31')).toBe('2026-12')
  })
})

describe('addMonths', () => {
  it.each([
    ['2026-11', 0, '2026-11'],
    ['2026-11', 1, '2026-12'],
    ['2026-12', 1, '2027-01'],
    ['2026-01', -1, '2025-12'],
    ['2026-12', -11, '2026-01'],
    ['2026-12', -12, '2025-12'],
    ['2026-03', -27, '2023-12'],
    ['2026-03', 34, '2029-01'],
  ])('%s and %i months is %s', (month, n, expected) => {
    expect(addMonths(month, n)).toBe(expected)
  })
})

describe('periodOf', () => {
  it.each([
    ['2026-01', '2026-01-31'],
    ['2026-02', '2026-02-28'],
    ['2028-02', '2028-02-29'],
    ['2000-02', '2000-02-29'],
    ['2100-02', '2100-02-28'],
    ['2026-04', '2026-04-30'],
    ['2026-12', '2026-12-31'],
  ])('%s goes from the 1st to %s', (month, to) => {
    expect(periodOf(month)).toEqual({ from: `${month}-01`, to })
  })
})

describe('yearBefore', () => {
  it.each([
    ['2026-12-23', '2025-12-23'],
    ['2026-01-01', '2025-01-01'],
    ['2026-12-31', '2025-12-31'],
    ['2028-02-29', '2027-02-28'],
    ['2029-02-28', '2028-02-28'],
  ])('%s → %s', (day, expected) => {
    expect(yearBefore(day)).toBe(expected)
  })
})

describe('labels', () => {
  it('writes every month in Spanish', () => {
    const labels = Array.from({ length: 12 }, (_, n) => monthLabel(addMonths('2026-01', n)))
    expect(labels).toEqual([
      'Enero 2026',
      'Febrero 2026',
      'Marzo 2026',
      'Abril 2026',
      'Mayo 2026',
      'Junio 2026',
      'Julio 2026',
      'Agosto 2026',
      'Septiembre 2026',
      'Octubre 2026',
      'Noviembre 2026',
      'Diciembre 2026',
    ])
  })

  it('writes a day without a leading zero', () => {
    expect(dayLabel('2026-11-30')).toBe('30 de noviembre de 2026')
    expect(dayLabel('2027-01-01')).toBe('1 de enero de 2027')
    expect(dayLabel('2026-12-31')).toBe('31 de diciembre de 2026')
  })
})

describe('everyDays', () => {
  it('says nothing with fewer than three different days', () => {
    expect(MIN_DAYS_FOR_AVERAGE).toBe(3)
    expect(everyDays(0, '2026-11-01', '2026-11-01')).toBeNull()
    expect(everyDays(1, '2026-11-01', '2026-11-01')).toBeNull()
    expect(everyDays(2, '2026-11-01', '2026-11-30')).toBeNull()
  })

  it('is the average from one day to the next', () => {
    expect(everyDays(3, '2026-11-01', '2026-11-03')).toBe(1)
    expect(everyDays(3, '2026-11-01', '2026-11-21')).toBe(10)
    expect(everyDays(6, '2026-11-01', '2026-11-26')).toBe(5)
  })

  it('rounds to the nearest day, and a half goes up', () => {
    expect(everyDays(4, '2026-11-01', '2026-11-11')).toBe(3)
    expect(everyDays(4, '2026-11-01', '2026-11-12')).toBe(4)
    expect(everyDays(3, '2026-11-01', '2026-11-06')).toBe(3)
  })

  it('crosses the end of the year and February 29', () => {
    expect(everyDays(3, '2026-12-22', '2027-01-11')).toBe(10)
    expect(everyDays(3, '2028-02-28', '2028-03-01')).toBe(1)
    expect(everyDays(3, '2027-02-27', '2027-03-01')).toBe(1)
  })
})

describe('everyDaysLabel', () => {
  it('has its own words for every day', () => {
    expect(everyDaysLabel(1)).toBe('cada día')
    expect(everyDaysLabel(2)).toBe('cada 2 días')
    expect(everyDaysLabel(14)).toBe('cada 14 días')
  })
})
