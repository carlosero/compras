import { showToast } from '../ui/toast'

/** Copies to the clipboard and says so; where the browser does not allow it, says what to do. */
export async function copy(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    showToast(done)
  } catch {
    showToast('No se pudo copiar: selecciónalo y cópialo a mano.')
  }
}

/** The address of the MCP: this same server, at /mcp. */
export function mcpAddress(): string {
  return `${window.location.origin}/mcp`
}
