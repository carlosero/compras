import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import styles from './List.module.css'

/** The keys, as the dialog shows them, and what they do. */
const SHORTCUTS: ReadonlyArray<{ keys: string[]; label: string; action: string }> = [
  { keys: ['/', 'N'], label: '/ o N', action: 'Escribir en «Añadir…»' },
  { keys: ['↑', '↓'], label: 'Flecha arriba o abajo', action: 'Moverte por la lista' },
  { keys: ['Espacio'], label: 'Espacio', action: 'Marcar o desmarcar' },
  { keys: ['E'], label: 'E', action: 'Abrir la ficha' },
  { keys: ['Supr', '⌫'], label: 'Suprimir o retroceso', action: 'Borrar (con «Deshacer»)' },
  { keys: ['Esc'], label: 'Escape', action: 'Cerrar las sugerencias o la ficha' },
  { keys: ['?'], label: 'Signo de interrogación', action: 'Ver los atajos' },
]

interface ShortcutsHelpProps {
  open: boolean
  onClose: () => void
}

/** «Atajos de teclado» (`?`): what each key does on the list. */
export function ShortcutsHelp({ open, onClose }: ShortcutsHelpProps) {
  return (
    <Dialog
      open={open}
      title="Atajos de teclado"
      description="No actúan mientras escribes en un campo."
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Entendido
        </Button>
      }
    >
      <dl className={styles.shortcuts}>
        {SHORTCUTS.map((shortcut) => (
          <div key={shortcut.action} className={styles.shortcut}>
            <dt>
              <span className={styles.keys} aria-hidden="true">
                {shortcut.keys.map((key) => (
                  <kbd key={key} className={styles.kbd}>
                    {key}
                  </kbd>
                ))}
              </span>
              <span className="sr-only">{shortcut.label}</span>
            </dt>
            <dd>{shortcut.action}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  )
}
