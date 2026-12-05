import { useEffect } from 'react'

/** «Título · Compras» in the browser tab while the page is shown. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · Compras` : 'Compras'
  }, [title])
}
