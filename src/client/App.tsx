import type { CSSProperties } from 'react'
import styles from './App.module.css'
import { Logo } from './ui/Logo'

const SECTIONS = [
  { id: 'produce', label: 'Produce' },
  { id: 'dairy', label: 'Dairy' },
  { id: 'meat', label: 'Carnes' },
  { id: 'aisles', label: 'Pasillos' },
] as const

/** Temporary page until the list arrives. */
export function App() {
  return (
    <main className={styles.page}>
      <Logo size={72} />
      <h1 className={styles.title}>Compras</h1>
      <p className={styles.lead}>Tu lista de compras, ordenada como la tienda.</p>
      <ul className={styles.sections} aria-label="Secciones">
        {SECTIONS.map((section) => (
          <li key={section.id} style={{ '--c': `var(--${section.id})` } as CSSProperties}>
            <span className={styles.dot} aria-hidden="true" />
            {section.label}
          </li>
        ))}
      </ul>
    </main>
  )
}
