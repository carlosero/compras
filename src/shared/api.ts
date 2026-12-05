// Shapes exchanged between the client and the server over /api.

export interface ApiErrorBody {
  /** Human-readable message in Spanish, safe to show as is. */
  error: string
  code: ApiErrorCode
  retryAfterSeconds?: number
  details?: string[]
}

export type ApiErrorCode = 'bad_request' | 'not_found' | 'too_large' | 'server_error'

export interface HealthInfo {
  /** false (with status 503) when the database does not answer. */
  ok: boolean
  version: string
}
