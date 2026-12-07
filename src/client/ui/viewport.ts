/** What a screen shows of the layout viewport (the visual viewport). */
export interface VisibleViewport {
  height: number
  offsetTop: number
  scale: number
}

export interface VisibleArea {
  /** Where the part in sight starts, from the top of the layout viewport, in px. */
  top: number
  /** The height that can be seen, in px. */
  height: number
  /** How much of the bottom the on-screen keyboard covers, in px. */
  keyboard: number
}

/**
 * The part of the page the keyboard leaves in sight. A phone that opens its
 * keyboard over the page (iOS, and Chrome without `interactive-widget`) keeps
 * the layout viewport and shrinks the visual one. A zoomed-in page shrinks it
 * too, but that is no keyboard: then nothing changes.
 */
export function visibleArea(layoutHeight: number, viewport: VisibleViewport): VisibleArea {
  if (viewport.scale > 1.01) return { top: 0, height: layoutHeight, keyboard: 0 }
  const covered = layoutHeight - viewport.height - viewport.offsetTop
  if (covered < 1) return { top: 0, height: layoutHeight, keyboard: 0 }
  return {
    top: Math.max(0, Math.round(viewport.offsetTop)),
    height: Math.round(viewport.height),
    keyboard: Math.round(covered),
  }
}

type ViewportSource = Pick<Window, 'innerHeight' | 'visualViewport'> & {
  document: Pick<Document, 'documentElement'>
}

/**
 * Keeps `--visible-top`, `--visible-height` and `--keyboard-inset` on the
 * root element, and `data-keyboard` while the keyboard is open, so dialogs,
 * the bottom sheet and the toasts stay in sight above it. Without
 * `visualViewport` nothing is set and the CSS falls back to the whole viewport.
 */
export function trackVisibleArea(win: ViewportSource = window): () => void {
  const viewport = win.visualViewport
  if (!viewport) return () => {}
  const root = win.document.documentElement
  let last: VisibleArea | null = null
  function update() {
    if (!viewport) return
    const area = visibleArea(win.innerHeight, viewport)
    if (
      last &&
      last.top === area.top &&
      last.height === area.height &&
      last.keyboard === area.keyboard
    )
      return
    last = area
    root.style.setProperty('--visible-top', `${area.top}px`)
    root.style.setProperty('--visible-height', `${area.height}px`)
    root.style.setProperty('--keyboard-inset', `${area.keyboard}px`)
    root.toggleAttribute('data-keyboard', area.keyboard > 0)
  }
  update()
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
  return () => {
    viewport.removeEventListener('resize', update)
    viewport.removeEventListener('scroll', update)
  }
}
