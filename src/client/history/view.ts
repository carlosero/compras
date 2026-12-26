// What the history screen shows, all of it in the address, so that «back» and
// reloading work: /historial?mes=2026-11, ?producto=Leche and ?buscar=leche.

import { monthSchema, productQuerySchema } from '../../shared/purchases'
import { cleanName } from '../../shared/text'

/** `month` undefined is the current one. In a product or a search, it is where it came from. */
export type HistoryView =
  | { kind: 'month'; month: string | undefined }
  | { kind: 'product'; name: string; month: string | undefined }
  | { kind: 'search'; search: string; month: string | undefined }

/** What the address asks for; what is not valid in it is as if it was not there. */
export function parseView(query: string): HistoryView {
  const params = new URLSearchParams(query)
  const month = monthSchema.safeParse(params.get('mes')).data
  const asked = productQuerySchema.safeParse({
    name: params.get('producto') ?? undefined,
    search: params.get('buscar') ?? undefined,
  }).data
  if (!asked) return { kind: 'month', month }
  return 'name' in asked
    ? { kind: 'product', name: cleanName(asked.name), month }
    : { kind: 'search', search: asked.search, month }
}

function href(params: Record<string, string>, month: string | undefined): string {
  const query = new URLSearchParams(month === undefined ? params : { ...params, mes: month })
  return `/historial?${query}`.replace(/\?$/, '')
}

export const monthHref = (month?: string) => href({}, month)

/** `month` is the one to go back to. */
export const productHref = (name: string, month?: string) => href({ producto: name }, month)

export const searchHref = (search: string, month?: string) => href({ buscar: search }, month)

/** The same key, the same answer: the month to go back to does not count. */
export function keyOf(view: HistoryView): string {
  if (view.kind === 'month') return `month:${view.month ?? ''}`
  return view.kind === 'product' ? `product:${view.name}` : `search:${view.search}`
}
