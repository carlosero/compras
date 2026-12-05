import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import type { Env, Hono } from 'hono'

/** Paths the server answers itself: the client never takes them over. */
const SERVER_PREFIXES = ['/api', '/mcp', '/oauth', '/.well-known']

export function isServerPath(path: string): boolean {
  return SERVER_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/** A last segment with an extension is a file: if it is missing, it is a 404. */
function looksLikeFile(path: string): boolean {
  const last = path.slice(path.lastIndexOf('/') + 1)
  return last.includes('.')
}

/**
 * Serves the built client: hashed assets with a long cache, other files
 * revalidated every time, and `index.html` for every other GET outside the
 * server's own paths, so the client router takes over.
 */
export function mountClient<E extends Env>(app: Hono<E>, clientDir: string): void {
  const indexHtml = readFileSync(join(clientDir, 'index.html'), 'utf8')

  const files = serveStatic({ root: clientDir })

  app.use('*', async (c, next) => {
    const path = c.req.path
    if (isServerPath(path) || path === '/' || path === '/index.html') return next()
    const res = await files(c, next)
    // serveStatic builds the response before its onFound hook runs, so the
    // cache policy goes on the response it returns.
    if (res instanceof Response && res.ok) {
      const immutable = path.startsWith('/assets/')
      res.headers.set(
        'Cache-Control',
        immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      )
    }
    return res
  })

  app.get('*', (c) => {
    const path = c.req.path
    if (isServerPath(path) || (looksLikeFile(path) && path !== '/index.html')) return c.notFound()
    c.header('Cache-Control', 'no-cache')
    return c.html(indexHtml)
  })
}
