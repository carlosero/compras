// Shapes exchanged between the client and the server over /api.

export interface ApiErrorBody {
  /** Human-readable message in Spanish, safe to show as is. */
  error: string
  code: ApiErrorCode
  retryAfterSeconds?: number
  details?: string[]
}

export type ApiErrorCode =
  | 'bad_request'
  | 'csrf'
  | 'email_taken'
  | 'list_full'
  | 'method_not_allowed'
  | 'name_taken'
  | 'not_found'
  | 'server_error'
  | 'signup_closed'
  | 'too_large'
  | 'too_many_attempts'
  | 'too_many_requests'
  | 'too_many_tokens'
  | 'unauthorized'
  | 'wrong_credentials'

export interface HealthInfo {
  /** false (with status 503) when the database does not answer. */
  ok: boolean
  version: string
}

export interface SessionUserInfo {
  /** The account's own id: this device keeps its copy of the list under it. */
  id: string
  email: string
}

export interface SessionInfo {
  authenticated: boolean
  /** The account of the session, or null without one. */
  user: SessionUserInfo | null
  /** Whether «Crear cuenta» is available (COMPRAS_SIGNUP is not «closed»). */
  signupOpen: boolean
}

/** POST /api/auth/login and POST /api/auth/register. */
export interface CredentialsBody {
  email: string
  password: string
}
