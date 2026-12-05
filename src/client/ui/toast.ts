import { create } from 'zustand'

export interface ToastAction {
  label: string
  onAction: () => void
}

export interface Toast {
  id: number
  text: string
  action?: ToastAction
}

/** How long a toast stays: enough to press «Deshacer». */
export const TOAST_MS = 5_000

export const useToast = create<{ toast: Toast | null }>()(() => ({ toast: null }))

let nextId = 0
let timer: ReturnType<typeof setTimeout> | undefined

function startTimer(id: number, ms: number) {
  clearTimeout(timer)
  timer = setTimeout(() => dismissToast(id), ms)
}

/** Shows one short message at the bottom (replacing the previous one). */
export function showToast(text: string, action?: ToastAction, ms = TOAST_MS): void {
  const toast: Toast = { id: ++nextId, text, action }
  useToast.setState({ toast })
  startTimer(toast.id, ms)
}

export function dismissToast(id?: number): void {
  const current = useToast.getState().toast
  if (!current || (id !== undefined && current.id !== id)) return
  clearTimeout(timer)
  useToast.setState({ toast: null })
}

/** While the pointer or the focus is on the toast, it does not go away. */
export function holdToast(): void {
  clearTimeout(timer)
}

export function releaseToast(): void {
  const current = useToast.getState().toast
  if (current) startTimer(current.id, TOAST_MS)
}
