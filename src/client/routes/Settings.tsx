import { Link } from 'wouter'
import { useSession } from '../session'
import { BackIcon } from '../ui/icons'
import { useDocumentTitle } from '../useDocumentTitle'
import styles from './Settings.module.css'

/** «Ajustes»: the account for now; installing and connecting Claude come later. */
export function Settings() {
  useDocumentTitle('Ajustes')
  const email = useSession((state) => state.user?.email)
  const logout = useSession((state) => state.logout)
  return (
    <main className={styles.page}>
      <nav className={styles.nav}>
        <Link href="/" className={styles.back}>
          <BackIcon />
          Lista
        </Link>
      </nav>
      <h1 className={styles.title}>Ajustes</h1>

      <section className={styles.group} aria-labelledby="ajustes-cuenta">
        <h2 id="ajustes-cuenta" className={styles.groupTitle}>
          Cuenta
        </h2>
        <div className={styles.card}>
          <div className={styles.line}>
            <span className={styles.email}>{email}</span>
            <button type="button" className={styles.action} onClick={() => void logout()}>
              Salir
            </button>
          </div>
        </div>
      </section>
    </main>
  )
}
