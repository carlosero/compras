import { describe, expect, it } from 'vitest'
import { dayIn, isTimeZone } from './timezone'

describe('isTimeZone', () => {
  it.each(['America/New_York', 'America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Etc/GMT+5', 'UTC'])(
    'accepts %s',
    (name) => {
      expect(isTimeZone(name)).toBe(true)
    },
  )

  it.each([
    ['nothing', ''],
    ['a space', ' '],
    ['an invented one', 'Foo/Bar'],
    ['the unknown one', 'Etc/Unknown'],
    ['an offset', '+01:00'],
    ['a negative offset', '-05:00'],
    ['an offset without a colon', '-0500'],
    ['a name with something else', "America/New_York'; --"],
  ])('rejects %s', (_, name) => {
    expect(isTimeZone(name)).toBe(false)
  })
})

describe('dayIn', () => {
  it.each([
    [
      'the last night of the month, west of UTC',
      'America/New_York',
      '2026-12-01T02:30:00.000Z',
      '2026-11-30',
    ],
    [
      'the first morning of the month, east of UTC',
      'Asia/Tokyo',
      '2026-11-30T16:00:00.000Z',
      '2026-12-01',
    ],
    [
      'New Year’s Eve, west of UTC',
      'America/Los_Angeles',
      '2027-01-01T07:59:59.999Z',
      '2026-12-31',
    ],
    ['New Year, east of UTC', 'Asia/Tokyo', '2026-12-31T15:00:00.000Z', '2027-01-01'],
    ['February 29', 'America/New_York', '2028-03-01T04:59:59.999Z', '2028-02-29'],
    ['the day after February 29', 'America/New_York', '2028-03-01T05:00:00.000Z', '2028-03-01'],
    // Clocks go forward on 2026-03-08 and back on 2026-11-01: midnight is at 05:00Z or at 04:00Z.
    [
      'before the midnight that starts the short day',
      'America/New_York',
      '2026-03-08T04:59:59.999Z',
      '2026-03-07',
    ],
    [
      'the midnight that starts the short day',
      'America/New_York',
      '2026-03-08T05:00:00.000Z',
      '2026-03-08',
    ],
    [
      'before the midnight that ends the short day',
      'America/New_York',
      '2026-03-09T03:59:59.999Z',
      '2026-03-08',
    ],
    [
      'the midnight that ends the short day',
      'America/New_York',
      '2026-03-09T04:00:00.000Z',
      '2026-03-09',
    ],
    [
      'the midnight that starts the long day',
      'America/New_York',
      '2026-11-01T04:00:00.000Z',
      '2026-11-01',
    ],
    [
      'before the midnight that ends the long day',
      'America/New_York',
      '2026-11-02T04:59:59.999Z',
      '2026-11-01',
    ],
    ['a date with an offset', 'America/New_York', '2026-12-01T03:30:00+01:00', '2026-11-30'],
    ['no time zone, before midnight in UTC', null, '2026-11-30T23:59:59.999Z', '2026-11-30'],
    ['no time zone, at midnight in UTC', null, '2026-12-01T00:00:00.000Z', '2026-12-01'],
    [
      'an invented zone, before midnight in UTC',
      'Foo/Bar',
      '2026-11-30T23:59:59.999Z',
      '2026-11-30',
    ],
    ['an invented zone, at midnight in UTC', 'Foo/Bar', '2026-12-01T00:00:00.000Z', '2026-12-01'],
    ['an offset, which is not a zone', '-05:00', '2026-12-01T00:00:00.000Z', '2026-12-01'],
  ])('%s', (_, timeZone, at, day) => {
    expect(dayIn(timeZone, at)).toBe(day)
    expect(dayIn(timeZone, Date.parse(at))).toBe(day)
  })
})
