import { useSession } from '../session'
import { Button } from '../ui/Button'
import { Logo } from '../ui/Logo'
import { useDocumentTitle } from '../useDocumentTitle'
import styles from './List.module.css'

/** The list screen. For now, only the account and «Salir». */
export function List() {
  const email = useSession((s) => s.user?.email)
  const logout = useSession((s) => s.logout)
  useDocumentTitle(null)
  return (
    <main className={styles.page}>
      <Logo size={56} />
      <h1 className={styles.title}>Compras</h1>
      <p className={styles.lead}>Tu lista llega muy pronto.</p>
      {email ? <p className={styles.account}>{email}</p> : null}
      <Button onClick={() => void logout()}>Salir</Button>
    </main>
  )
}
