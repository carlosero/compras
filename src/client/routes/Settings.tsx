import { Link } from 'wouter'
import { install } from '../pwa/install'
import { usePwa } from '../pwa/state'
import { useSession } from '../session'
import { ConnectClaude } from '../settings/ConnectClaude'
import { ConnectedApps } from '../settings/ConnectedApps'
import { PersonalTokens } from '../settings/PersonalTokens'
import { Button } from '../ui/Button'
import { BackIcon } from '../ui/icons'
import { useDocumentTitle } from '../useDocumentTitle'
import styles from './Settings.module.css'

/** «Instalar la app»: the browser's own dialog when it offers one; if not, the steps. */
function InstallApp() {
  const offered = usePwa((state) => state.installOffer !== null)
  const installed = usePwa((state) => state.installed)
  if (installed) {
    return (
      <div className={styles.line}>
        <span className={styles.text}>Ya la tienes instalada.</span>
      </div>
    )
  }
  return (
    <>
      <div className={`${styles.line} ${styles.column}`}>
        <span className={styles.text}>
          Tenla en el teléfono y en el ordenador como una app más. Abre también sin conexión.
        </span>
        {offered ? (
          <Button variant="primary" size="sm" onClick={() => void install()}>
            Instalar
          </Button>
        ) : null}
      </div>
      {offered ? null : (
        <ol className={styles.steps} aria-label="Cómo instalarla">
          <li>
            En Chrome: menú <b>⋮</b> → <b>Enviar, guardar y compartir</b> →{' '}
            <b>Instalar página como app</b>.
          </li>
          <li>
            En iPhone: <b>Compartir</b> → <b>Añadir a pantalla de inicio</b>.
          </li>
        </ol>
      )}
    </>
  )
}

/** «Ajustes»: the account, installing the app, connecting Claude and what is connected. */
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

      <section className={styles.group} aria-labelledby="ajustes-instalar">
        <h2 id="ajustes-instalar" className={styles.groupTitle}>
          Instalar la app
        </h2>
        <div className={styles.card}>
          <InstallApp />
        </div>
      </section>

      <ConnectClaude />
      <ConnectedApps />
      <PersonalTokens />
    </main>
  )
}
