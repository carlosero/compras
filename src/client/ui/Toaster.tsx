import styles from './Toaster.module.css'
import { dismissToast, holdToast, releaseToast, useToast } from './toast'

/** Where toasts appear: «Borrado · Deshacer», at the bottom, one at a time. */
export function Toaster() {
  const toast = useToast((state) => state.toast)
  return (
    <div className={styles.region} role="status" aria-live="polite">
      {toast ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: the pointer or the focus on it only pauses the timer
        <div
          key={toast.id}
          className={toast.action ? styles.toast : `${styles.toast} ${styles.plain}`}
          onPointerEnter={holdToast}
          onPointerLeave={releaseToast}
          onFocus={holdToast}
          onBlur={releaseToast}
        >
          <span>{toast.text}</span>
          {toast.action ? (
            <button
              type="button"
              className={styles.action}
              onClick={() => {
                dismissToast(toast.id)
                toast.action?.onAction()
              }}
            >
              {toast.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
