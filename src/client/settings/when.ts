// Dates as Ajustes shows them: «Creado el 5 dic. · usado hace 2 h».

const MONTHS = [
  'ene.',
  'feb.',
  'mar.',
  'abr.',
  'may.',
  'jun.',
  'jul.',
  'ago.',
  'sept.',
  'oct.',
  'nov.',
  'dic.',
]

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** «5 dic.», or «2 ene. de 2025» when it is not this year (local time). */
function day(iso: string, now: number): string {
  const date = new Date(iso)
  const text = `${date.getDate()} ${MONTHS[date.getMonth()]}`
  return date.getFullYear() === new Date(now).getFullYear()
    ? text
    : `${text} de ${date.getFullYear()}`
}

export function createdOn(iso: string, now: number = Date.now()): string {
  return `Creado el ${day(iso, now)}`
}

export function usedAgo(iso: string | null, now: number = Date.now()): string {
  if (iso === null) return 'sin usar'
  const elapsed = Math.max(0, now - Date.parse(iso))
  if (elapsed < MINUTE) return 'usado hace un momento'
  if (elapsed < HOUR) return `usado hace ${Math.floor(elapsed / MINUTE)} min`
  if (elapsed < DAY) return `usado hace ${Math.floor(elapsed / HOUR)} h`
  const days = Math.floor(elapsed / DAY)
  if (days < 30) return `usado hace ${days} ${days === 1 ? 'día' : 'días'}`
  return `usado el ${day(iso, now)}`
}
