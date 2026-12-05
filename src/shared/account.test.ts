import { describe, expect, it } from 'vitest'
import { checkEmail, checkNewPassword, normalizeEmail, passwordBytes } from './account'

describe('checkEmail', () => {
  it('accepts an email and keeps it in lowercase without spaces', () => {
    expect(checkEmail('  Ana@Example.COM ')).toEqual({ ok: true, value: 'ana@example.com' })
    expect(normalizeEmail(' LUIS@compras.test')).toBe('luis@compras.test')
  })

  it('asks for an email when there is none', () => {
    expect(checkEmail('   ')).toEqual({ ok: false, error: 'Escribe tu correo.' })
    expect(checkEmail(undefined)).toEqual({ ok: false, error: 'Escribe tu correo.' })
  })

  it.each(['ana', 'ana@', '@example.com', 'ana@example', 'ana @example.com'])(
    'rejects %s',
    (value) => {
      expect(checkEmail(value)).toMatchObject({
        ok: false,
        error: expect.stringContaining('no parece válido'),
      })
    },
  )

  it('rejects emails longer than 254 characters', () => {
    const long = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`
    expect(long.length).toBeGreaterThan(254)
    expect(checkEmail(long).ok).toBe(false)
  })
})

describe('checkNewPassword', () => {
  it('needs at least 10 characters', () => {
    expect(checkNewPassword('')).toEqual({ ok: false, error: 'Escribe una contraseña.' })
    expect(checkNewPassword('corta')).toEqual({
      ok: false,
      error: 'La contraseña necesita al menos 10 caracteres.',
    })
    expect(checkNewPassword('diez-letra')).toEqual({ ok: true, value: 'diez-letra' })
  })

  it('counts characters, not bytes, for the minimum', () => {
    expect(checkNewPassword('ñandúñandú').ok).toBe(true)
  })

  it('stops at the 72 bytes bcrypt reads', () => {
    expect(checkNewPassword('x'.repeat(72)).ok).toBe(true)
    expect(checkNewPassword('x'.repeat(73))).toMatchObject({ ok: false })
    expect(passwordBytes('ñ'.repeat(36))).toBe(72)
    expect(checkNewPassword('ñ'.repeat(37)).ok).toBe(false)
  })
})
