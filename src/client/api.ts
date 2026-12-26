import type { ApiErrorBody, ApiErrorCode, CredentialsBody, SessionInfo } from '../shared/api'
import type {
  AddItemInput,
  AddItemsResponse,
  ClearListResponse,
  ClearScope,
  ListSnapshot,
  RemoveItemResponse,
  UpdateItemBody,
  UpdateItemResponse,
} from '../shared/item'
import type {
  AuthorizeDecisionBody,
  AuthorizeDecisionResponse,
  ConnectionsResponse,
  OAuthClientResponse,
} from '../shared/oauth'
import type { ProductsResponse } from '../shared/products'
import type { MonthHistoryResponse, ProductHistoryResponse } from '../shared/purchases'
import { TIME_ZONE_HEADER } from '../shared/timezone'
import type { CreatedTokenResponse, TokensResponse } from '../shared/tokens'

/** An API failure with a message that can be shown to the user as is. */
export class ApiError extends Error {
  readonly status: number
  readonly code: ApiErrorCode | 'network'
  readonly retryAfterSeconds: number | undefined
  readonly details: string[] | undefined

  constructor(status: number, body: ApiErrorBody | null, fallback: string) {
    super(body?.error ?? fallback)
    this.name = 'ApiError'
    this.status = status
    this.code = status === 0 ? 'network' : (body?.code ?? 'server_error')
    this.retryAfterSeconds = body?.retryAfterSeconds
    this.details = body?.details
  }
}

let unauthorizedHandler: (() => void) | null = null

/** Called when an API request answers 401: the session is gone. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { error?: unknown }).error === 'string'
  )
}

export interface RequestOptions {
  signal?: AbortSignal
  headers?: Record<string, string>
}

/**
 * An answer that takes longer than this to arrive whole is taken as lost, as
 * with no connection: with bad signal a request can hang for minutes, also
 * halfway through the body, and the changes of the list wait behind it. They
 * are tried again later.
 */
export const REQUEST_TIMEOUT_MS = 20_000

/** An answer that arrived whole, with its body already read. */
export interface Answer {
  status: number
  ok: boolean
  /** The JSON of the body; undefined when there is none, or an error came without it. */
  data: unknown
}

async function readBody(res: Response): Promise<unknown> {
  if (res.status === 204 || res.status === 304) return undefined
  try {
    return await res.json()
  } catch (error) {
    // The status of an error already says enough. Without the body of a good
    // answer there is no answer: it was cut, or it is the page of a Wi-Fi portal.
    if (res.ok) throw error
    return undefined
  }
}

/** The answer as it came, for callers that need the status (304). */
export async function send(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  options: RequestOptions = {},
): Promise<Answer> {
  const { signal } = options
  const controller = new AbortController()
  const stop = () => controller.abort(signal?.reason)
  if (signal?.aborted) stop()
  signal?.addEventListener('abort', stop)
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(`/api${path}`, {
      method,
      // Always JSON: the server rejects writes that are not (CSRF guard).
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...options.headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal: controller.signal,
    })
    const data = await readBody(res)
    // An error whose body stopped halfway because the caller asked.
    signal?.throwIfAborted()
    return { status: res.status, ok: res.ok, data }
  } catch {
    if (signal?.aborted) throw signal.reason
    throw new ApiError(0, null, 'No hay conexión con el servidor.')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}

/** Turns a failed answer into an ApiError (and reports a lost session). */
export function failure({ status, data }: Answer, path: string): ApiError {
  if (status === 401 && !path.startsWith('/auth/')) unauthorizedHandler?.()
  return new ApiError(
    status,
    isErrorBody(data) ? data : null,
    `El servidor respondió con un error (${status}).`,
  )
}

export async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const answer = await send(method, path, body, options)
  if (!answer.ok) throw failure(answer, path)
  return answer.data as T
}

export const authApi = {
  session: () => request<SessionInfo>('GET', '/auth/session'),
  login: (body: CredentialsBody) => request<SessionInfo>('POST', '/auth/login', body),
  register: (body: CredentialsBody) => request<SessionInfo>('POST', '/auth/register', body),
  logout: () => request<void>('POST', '/auth/logout'),
}

/**
 * The time zone of the device, so a purchase counts on the day it was there.
 * Read on every request: the phone can travel with the app open. A browser
 * that does not say it must not stop the request (a change would be lost).
 */
function timeZoneHeader(): Record<string, string> {
  try {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions()
    return timeZone ? { [TIME_ZONE_HEADER]: timeZone } : {}
  } catch {
    return {}
  }
}

export const listApi = {
  /** The list, or null when it has not changed since `revision` (304). */
  async get(revision?: number): Promise<ListSnapshot | null> {
    const headers = timeZoneHeader()
    if (revision !== undefined) headers['if-none-match'] = `"${revision}"`
    const answer = await send('GET', '/list', undefined, { headers })
    if (answer.status === 304) return null
    if (!answer.ok) throw failure(answer, '/list')
    return answer.data as ListSnapshot
  },
  add: (items: AddItemInput[]) => request<AddItemsResponse>('POST', '/items', { items }),
  update: (id: string, patch: UpdateItemBody) =>
    request<UpdateItemResponse>('PATCH', `/items/${id}`, patch, { headers: timeZoneHeader() }),
  remove: (id: string) => request<RemoveItemResponse>('DELETE', `/items/${id}`),
  clear: (scope: ClearScope) => request<ClearListResponse>('POST', '/list/clear', { scope }),
  /** What the list learned of the names it has had. */
  products: () => request<ProductsResponse>('GET', '/products'),
}

export const historyApi = {
  /** What was bought in a month («2026-11»); without it, the current one. */
  month: (month?: string, options?: Pick<RequestOptions, 'signal'>) =>
    request<MonthHistoryResponse>(
      'GET',
      month === undefined ? '/purchases' : `/purchases?${new URLSearchParams({ month })}`,
      undefined,
      options,
    ),
  /** One product by its name, or all the ones that have the words of a text, added up. */
  product: (
    query: { name: string } | { search: string },
    options?: Pick<RequestOptions, 'signal'>,
  ) =>
    request<ProductHistoryResponse>(
      'GET',
      `/purchases/product?${new URLSearchParams(query)}`,
      undefined,
      options,
    ),
}

export const tokensApi = {
  list: () => request<TokensResponse>('GET', '/tokens'),
  /** The answer carries the token itself: the only time it is seen. */
  create: (name: string) => request<CreatedTokenResponse>('POST', '/tokens', { name }),
  revoke: (id: string) => request<void>('DELETE', `/tokens/${id}`),
}

export const oauthApi = {
  /**
   * Who is asking and where the answer goes, for «Conectar»: 404 when the
   * client is unknown, 400 when the redirect_uri is not one it registered.
   */
  client: (clientId: string, redirectUri: string) =>
    request<OAuthClientResponse>(
      'GET',
      `/oauth/client?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri })}`,
    ),
  /** «Permitir» or «Cancelar»: where the browser goes next. */
  authorize: (body: AuthorizeDecisionBody) =>
    request<AuthorizeDecisionResponse>('POST', '/oauth/authorize', body),
}

export const connectionsApi = {
  list: () => request<ConnectionsResponse>('GET', '/connections'),
  disconnect: (clientId: string) =>
    request<void>('DELETE', `/connections/${encodeURIComponent(clientId)}`),
}
