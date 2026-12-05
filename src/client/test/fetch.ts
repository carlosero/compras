import { vi } from 'vitest'

export type Handler = (init: RequestInit | undefined, url: string) => Response | Promise<Response>

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

/** The handler for "METHOD /path": exact, or a pattern like "PATCH /api/items/:id". */
function find(routes: Record<string, Handler>, key: string): Handler | undefined {
  const exact = routes[key]
  if (exact) return exact
  const [method, path = ''] = key.split(' ')
  const parts = path.split('/')
  for (const [pattern, handler] of Object.entries(routes)) {
    const [patternMethod, patternPath = ''] = pattern.split(' ')
    const patternParts = patternPath.split('/')
    if (
      patternMethod === method &&
      patternParts.length === parts.length &&
      patternParts.every((part, i) => part.startsWith(':') || part === parts[i])
    ) {
      return handler
    }
  }
  return undefined
}

/**
 * Replaces global fetch with a router keyed by "METHOD /api/path" (a segment
 * like ":id" matches any). Unknown requests fail the test loudly.
 */
export function mockApi(routes: Record<string, Handler>) {
  const calls: Array<{ key: string; body: unknown; headers: Record<string, string> }> = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = new URL(url, 'http://localhost').pathname
    const key = `${init?.method ?? 'GET'} ${path}`
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ key, body, headers: (init?.headers ?? {}) as Record<string, string> })
    const handler = find(routes, key)
    if (!handler) throw new Error(`Unexpected request: ${key}`)
    return handler(init, url)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}
