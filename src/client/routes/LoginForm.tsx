import { type FormEvent, useState } from 'react'
import { ApiError } from '../api'
import { useSession } from '../session'
import { Button } from '../ui/Button'
import { TextField } from '../ui/TextField'
import styles from './Auth.module.css'

/** A message for a failed login or sign-up that can be shown as is. */
export function authErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'wrong_credentials':
        return 'El correo o la contraseña no son correctos. Vuelve a probar.'
      case 'too_many_attempts': {
        const minutes = Math.max(1, Math.ceil((error.retryAfterSeconds ?? 900) / 60))
        return `Demasiados intentos. Espera ${minutes === 1 ? 'un minuto' : `${minutes} minutos`} y vuelve a probar.`
      }
      case 'network':
        return 'No hay conexión con el servidor. Vuelve a probar en un momento.'
      default:
        return error.message
    }
  }
  return 'Algo salió mal. Vuelve a probar en un momento.'
}

interface LoginFormProps {
  /**
   * When the session ends while using the app, the account is known: the form
   * only asks for its password.
   */
  fixedEmail?: string
}

/** Email and password: used by «Entrar» and when a session ends. */
export function LoginForm({ fixedEmail }: LoginFormProps) {
  const login = useSession((s) => s.login)
  const [email, setEmail] = useState(fixedEmail ?? '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ready = email.trim().length > 0 && password.length > 0

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      await login(email, password)
    } catch (err) {
      setError(authErrorMessage(err))
      setBusy(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={onSubmit} noValidate>
      {fixedEmail ? (
        <p className={styles.account}>
          Entras como <strong>{fixedEmail}</strong>
        </p>
      ) : (
        <TextField
          label="Correo"
          type="email"
          name="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      )}
      <TextField
        label="Contraseña"
        type="password"
        name="password"
        autoComplete="current-password"
        autoFocus={Boolean(fixedEmail)}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={error}
      />
      <Button type="submit" variant="primary" block disabled={!ready || busy}>
        {busy ? 'Entrando…' : 'Entrar'}
      </Button>
    </form>
  )
}
