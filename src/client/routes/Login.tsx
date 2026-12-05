import { Link, useSearch } from 'wouter'
import { useSession } from '../session'
import { Logo } from '../ui/Logo'
import { useDocumentTitle } from '../useDocumentTitle'
import styles from './Auth.module.css'
import { LoginForm } from './LoginForm'

export function Login() {
  const signupOpen = useSession((s) => s.signupOpen)
  const search = useSearch()
  useDocumentTitle('Entrar')
  return (
    <main className={styles.page}>
      <div className={styles.column}>
        <div className={styles.brand}>
          <Logo size={56} />
          <h1 className={styles.title}>Compras</h1>
          <p className={styles.lead}>Tu lista de compras, ordenada como la tienda.</p>
        </div>
        <div className={styles.card}>
          <LoginForm />
        </div>
        {signupOpen ? (
          <p className={styles.alternative}>
            ¿Aún no tienes cuenta?{' '}
            <Link href={`/registro${search ? `?${search}` : ''}`}>Crear cuenta</Link>
          </p>
        ) : null}
      </div>
    </main>
  )
}
