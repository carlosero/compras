import { type FormEvent, useState } from 'react'
import { Link, useSearch } from 'wouter'
import { checkEmail, checkNewPassword, PASSWORD_MIN_LENGTH } from '../../shared/account'
import { ApiError } from '../api'
import { useSession } from '../session'
import { Button } from '../ui/Button'
import { Logo } from '../ui/Logo'
import { TextField } from '../ui/TextField'
import { useDocumentTitle } from '../useDocumentTitle'
import styles from './Auth.module.css'
import { authErrorMessage } from './LoginForm'

interface FieldErrors {
  email?: string
  password?: string
  repeat?: string
  form?: string
}

/** Checks the form before sending it, with the same rules as the server. */
export function validateRegistration(email: string, password: string, repeat: string): FieldErrors {
  const errors: FieldErrors = {}
  const emailCheck = checkEmail(email)
  if (!emailCheck.ok) errors.email = emailCheck.error
  const passwordCheck = checkNewPassword(password)
  if (!passwordCheck.ok) errors.password = passwordCheck.error
  else if (repeat !== password) errors.repeat = 'Las dos contraseñas no coinciden.'
  return errors
}

function RegisterForm() {
  const register = useSession((s) => s.register)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const found = validateRegistration(email, password, repeat)
    setErrors(found)
    if (Object.keys(found).length > 0) return
    setBusy(true)
    try {
      await register(email, password)
    } catch (error) {
      const message = authErrorMessage(error)
      setErrors(
        error instanceof ApiError && error.code === 'email_taken'
          ? { email: message }
          : { form: message },
      )
      setBusy(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={onSubmit} noValidate>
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
        error={errors.email}
      />
      <TextField
        label="Contraseña"
        type="password"
        name="new-password"
        autoComplete="new-password"
        hint={`Al menos ${PASSWORD_MIN_LENGTH} caracteres. No hay forma de recuperarla: guárdala bien.`}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={errors.password}
      />
      <TextField
        label="Repite la contraseña"
        type="password"
        name="repeat-password"
        autoComplete="new-password"
        value={repeat}
        onChange={(event) => setRepeat(event.target.value)}
        error={errors.repeat}
      />
      {errors.form ? (
        <p className={styles.formError} role="alert">
          {errors.form}
        </p>
      ) : null}
      <Button type="submit" variant="primary" block disabled={busy}>
        {busy ? 'Creando la cuenta…' : 'Crear cuenta'}
      </Button>
    </form>
  )
}

/** «Crear cuenta»: the email is the user name; no email is ever sent. */
export function Register() {
  const signupOpen = useSession((s) => s.signupOpen)
  const search = useSearch()
  useDocumentTitle('Crear cuenta')
  return (
    <main className={styles.page}>
      <div className={styles.column}>
        <div className={styles.brand}>
          <Logo size={56} />
          <h1 className={styles.title}>Crear cuenta</h1>
          <p className={styles.lead}>Tu correo y una contraseña. Nada más.</p>
        </div>
        <div className={styles.card}>
          {signupOpen ? (
            <RegisterForm />
          ) : (
            <p className={styles.notice}>Ahora mismo no se pueden crear cuentas nuevas.</p>
          )}
        </div>
        <p className={styles.alternative}>
          ¿Ya tienes cuenta? <Link href={`/entrar${search ? `?${search}` : ''}`}>Entrar</Link>
        </p>
      </div>
    </main>
  )
}
