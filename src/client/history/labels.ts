import { dayLabel } from '../../shared/purchases'

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** «1 vez», «6 veces». */
export const timesLabel = (n: number) => count(n, 'vez', 'veces')

/** «1 producto», «23 productos». */
export const productsLabel = (n: number) => count(n, 'producto', 'productos')

/** «1 compra», «41 compras». */
export const purchasesLabel = (n: number) => count(n, 'compra', 'compras')

/** What the list has not sent yet, with the words of its own screen; null when nothing waits. */
export function waitingText(waiting: number, offline: boolean): string | null {
  if (waiting === 0) return null
  return offline ? `Sin conexión · ${count(waiting, 'cambio', 'cambios')} por enviar` : 'Enviando…'
}

/** After saying that there is nothing, while something waits to be sent. */
export const NOT_COUNTED = ', sin contar lo que falta por enviar'

/** «3 de noviembre», with its year if it is not the one of `reference` (a day or a month). */
export function dayText(day: string, reference: string): string {
  const label = dayLabel(day)
  const year = ` de ${day.slice(0, 4)}`
  return day.slice(0, 4) === reference.slice(0, 4) ? label.slice(0, -year.length) : label
}

/** «noviembre de 2026», to go inside a sentence. */
export function monthInText(month: string): string {
  return dayLabel(`${month}-01`).slice('1 de '.length)
}
