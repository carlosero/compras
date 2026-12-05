// Accounts: the email is the user name. Shared by the forms and the server.
import { z } from './zod'

export const EMAIL_MAX_LENGTH = 254
export const PASSWORD_MIN_LENGTH = 10
/** bcrypt only looks at the first 72 bytes of a password. */
export const PASSWORD_MAX_BYTES = 72

export type FieldCheck = { ok: true; value: string } | { ok: false; error: string }

const emailFormat = z.email()

/** «  Ana@Example.COM » and «ana@example.com» are the same account. */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase()
}

export function checkEmail(raw: unknown): FieldCheck {
  const email = typeof raw === 'string' ? normalizeEmail(raw) : ''
  if (email.length === 0) return { ok: false, error: 'Escribe tu correo.' }
  if (email.length > EMAIL_MAX_LENGTH || !emailFormat.safeParse(email).success) {
    return { ok: false, error: 'Ese correo no parece válido. Revisa que esté bien escrito.' }
  }
  return { ok: true, value: email }
}

export function passwordBytes(password: string): number {
  return new TextEncoder().encode(password).length
}

/** Rules for a new password: long enough, and within what bcrypt reads. */
export function checkNewPassword(raw: unknown): FieldCheck {
  const password = typeof raw === 'string' ? raw : ''
  if (password.length === 0) return { ok: false, error: 'Escribe una contraseña.' }
  if ([...password].length < PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      error: `La contraseña necesita al menos ${PASSWORD_MIN_LENGTH} caracteres.`,
    }
  }
  if (passwordBytes(password) > PASSWORD_MAX_BYTES) {
    return {
      ok: false,
      error: `La contraseña es demasiado larga: como mucho ${PASSWORD_MAX_BYTES} caracteres.`,
    }
  }
  return { ok: true, value: password }
}
