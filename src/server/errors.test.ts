import { describe, expect, it } from 'vitest'
import { describeError } from './errors'

describe('describeError', () => {
  it('uses the message of an ordinary error', () => {
    expect(describeError(new Error('Postgres no respondió a tiempo'))).toBe(
      'Postgres no respondió a tiempo',
    )
  })

  it('opens an AggregateError with an empty message, like a refused connection', () => {
    const refused = (address: string) =>
      Object.assign(new Error(`connect ECONNREFUSED ${address}`), { code: 'ECONNREFUSED' })
    const error = new AggregateError([refused('::1:5434'), refused('127.0.0.1:5434')], '')
    expect(describeError(error)).toBe(
      'connect ECONNREFUSED ::1:5434; connect ECONNREFUSED 127.0.0.1:5434',
    )
  })

  it('falls back to the code or the name', () => {
    expect(describeError(Object.assign(new Error(''), { code: 'ECONNRESET' }))).toBe('ECONNRESET')
    expect(describeError(new TypeError(''))).toBe('TypeError')
    expect(describeError('texto')).toBe('texto')
  })
})
