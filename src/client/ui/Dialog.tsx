import { type ReactNode, useEffect, useId, useRef } from 'react'
import styles from './Dialog.module.css'

export interface DialogProps {
  open: boolean
  title: string
  onClose: () => void
  children?: ReactNode
  /** Buttons, aligned at the end. */
  footer?: ReactNode
  /** Short explanation under the title. */
  description?: ReactNode
  /** On a phone, slide up from the bottom (a sheet); a centered box otherwise. */
  sheet?: boolean
  /** `alertdialog` for confirmations that interrupt. */
  role?: 'dialog' | 'alertdialog'
  /** Hide the title visually (it still names the dialog). */
  hideTitle?: boolean
  /**
   * What gets the focus on opening: the first control (default) or the dialog
   * itself, so a phone does not open its keyboard on a form it only shows.
   */
  initialFocus?: 'content' | 'dialog'
}

/**
 * Modal dialog on top of the native <dialog> (focus trap, Esc and top layer
 * for free). Content is only mounted while open, so forms start fresh.
 */
export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  description,
  sheet,
  role = 'dialog',
  hideTitle,
  initialFocus = 'content',
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      // showModal() focuses the first control. To focus the box instead, its
      // content is inert meanwhile (Chrome ignores autofocus on the dialog), so
      // no field takes the focus even for a moment and a phone keeps its
      // keyboard closed. All in one task: nothing is painted in between.
      const content = initialFocus === 'dialog' ? dialog.querySelector<HTMLElement>('div') : null
      if (content) content.inert = true
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
      if (content) {
        content.inert = false
        dialog.focus()
      }
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
    }
  }, [open, initialFocus])

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      role={role === 'alertdialog' ? 'alertdialog' : undefined}
      className={[styles.dialog, sheet ? styles.sheet : null].filter(Boolean).join(' ')}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onMouseDown={(event) => {
        // A press on the backdrop (the dialog box itself, outside the panel) closes it.
        if (event.target === event.currentTarget) onClose()
      }}
    >
      {open ? (
        <div className={styles.panel}>
          {sheet ? <div className={styles.grabber} aria-hidden="true" /> : null}
          <h2 id={titleId} className={hideTitle ? 'sr-only' : styles.title}>
            {title}
          </h2>
          {description ? (
            <div id={descriptionId} className={styles.description}>
              {description}
            </div>
          ) : null}
          {children ? <div className={styles.body}>{children}</div> : null}
          {footer ? <div className={styles.footer}>{footer}</div> : null}
        </div>
      ) : null}
    </dialog>
  )
}
