import type { MiddlewareHandler } from 'hono'

/**
 * Cloudflare terminates TLS and reaches the origin over plain HTTP, telling us
 * the visitor's scheme in `CF-Visitor: {"scheme":"http"}`.
 */
export function visitorScheme(header: string | undefined): 'http' | 'https' | null {
  if (!header) return null
  try {
    const parsed: unknown = JSON.parse(header)
    if (parsed && typeof parsed === 'object' && 'scheme' in parsed) {
      const scheme = (parsed as { scheme: unknown }).scheme
      if (scheme === 'http' || scheme === 'https') return scheme
    }
  } catch {
    // A malformed header is treated as absent.
  }
  return null
}

/** Redirects plain-HTTP visitors to https and sends HSTS to https ones. */
export function httpsOnly(): MiddlewareHandler {
  return async (c, next) => {
    const scheme = visitorScheme(c.req.header('cf-visitor'))
    if (scheme === 'http') {
      const url = new URL(c.req.url)
      const host = c.req.header('host') ?? url.host
      return c.redirect(`https://${host}${url.pathname}${url.search}`, 301)
    }
    await next()
    if (scheme === 'https') {
      c.header('Strict-Transport-Security', 'max-age=31536000')
    }
  }
}
