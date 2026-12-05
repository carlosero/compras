import type { ReactNode } from 'react'
import styles from './FullPageMessage.module.css'

interface FullPageMessageProps {
  title?: string
  children?: ReactNode
  actions?: ReactNode
  busy?: boolean
}

/** A calm, centered message for loading, errors and missing pages. */
export function FullPageMessage({ title, children, actions, busy }: FullPageMessageProps) {
  return (
    <main className={styles.page} aria-busy={busy || undefined}>
      <div className={styles.box}>
        {busy ? <span className={styles.spinner} aria-label="Cargando" role="img" /> : null}
        {title ? <h1 className={styles.title}>{title}</h1> : null}
        {children ? <div className={styles.body}>{children}</div> : null}
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
    </main>
  )
}
