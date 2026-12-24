// The day of a purchase is the one on the phone, not the one in UTC: what is
// bought on the last night of the month counts in that month.

/** The header in which the app says the time zone of the device, by its IANA name. */
export const TIME_ZONE_HEADER = 'x-time-zone'

/** Whether it is the IANA name of a time zone («America/New_York»), as far as this system knows. */
export function isTimeZone(name: string): boolean {
  // Intl also takes offsets («+01:00»): they are not names, and Postgres reads their sign backwards.
  if (!/^[a-z]/i.test(name)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name })
    return true
  } catch {
    return false
  }
}

/** The day («2026-11-30») a moment falls on in a time zone; without a valid one, in UTC. */
export function dayIn(timeZone: string | null, at: string | number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone !== null && isTimeZone(timeZone) ? timeZone : 'UTC',
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(at))
  const part = (type: 'year' | 'month' | 'day') =>
    parts.find((candidate) => candidate.type === type)?.value ?? ''
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`
}
