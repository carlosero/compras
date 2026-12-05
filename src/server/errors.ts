/**
 * A short description of an error for the logs. Node reports a refused
 * connection as an AggregateError with an empty message (one error per
 * address tried), so the inner errors are used then.
 */
export function describeError(error: unknown): string {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return [...new Set(error.errors.map(describeError))].join('; ')
  }
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return error.message || code || error.name
  }
  return String(error)
}
