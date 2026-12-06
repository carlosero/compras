import { getConnInfo } from '@hono/node-server/conninfo'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { checkEmail, checkNewPassword, normalizeEmail } from '../../shared/account'
import type { ApiErrorBody, SessionInfo } from '../../shared/api'
import {
  hashPassword,
  isWellFormedSessionToken,
  SESSION_COOKIE,
  SESSION_RENEW_AFTER_MS,
  SESSION_TTL_MS,
  verifyPassword,
} from '../auth'
import type { Accounts, SessionUser } from '../domain/accounts'
import type { AuthLimiters, LimitDecision } from '../limits'

/** What the session middleware leaves for the routes. */
export interface AppEnv {
  Variables: {
    /** The account of the request's session, or null without one. */
    user: SessionUser | null
  }
}

export interface AuthDeps {
  accounts: Accounts
  limiters: AuthLimiters
  signupOpen: boolean
  secureCookies: boolean
  bcryptCost: number
  now: () => number
}

/** Cloudflare's view of the visitor first; the socket address otherwise. */
export function clientIp(c: Context): string {
  const fromCloudflare = c.req.header('cf-connecting-ip')?.trim()
  if (fromCloudflare) return fromCloudflare
  try {
    return getConnInfo(c).remote.address ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

function cookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: 'Lax', path: '/' } as const
}

function setSessionCookie(c: Context, deps: AuthDeps, token: string, expiresAt: number): void {
  setCookie(c, SESSION_COOKIE, token, {
    ...cookieOptions(deps.secureCookies),
    maxAge: Math.max(0, Math.floor((expiresAt - deps.now()) / 1000)),
  })
}

/**
 * Reads the session cookie (if any) and leaves its account in `c.var.user`. A
 * session used more than a day after its last renewal gets 30 more days.
 */
export function loadSession(deps: AuthDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set('user', null)
    const token = getCookie(c, SESSION_COOKIE)
    if (isWellFormedSessionToken(token)) {
      const session = await deps.accounts.findSession(token)
      if (session) {
        c.set('user', session.user)
        if (session.expiresAt - deps.now() < SESSION_TTL_MS - SESSION_RENEW_AFTER_MS) {
          const expiresAt = await deps.accounts.renewSession(session.tokenHash)
          setSessionCookie(c, deps, token, expiresAt)
        }
      }
    }
    return next()
  }
}

export function requireSession(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.get('user')) {
      return c.json<ApiErrorBody>(
        { error: 'Necesitas entrar de nuevo.', code: 'unauthorized' },
        401,
      )
    }
    return next()
  }
}

/** The account of a route behind requireSession(). */
export function sessionUser(c: Context<AppEnv>): SessionUser {
  const user = c.get('user')
  if (!user) throw new Error('sessionUser() used on a route without requireSession()')
  return user
}

export function tooManyAttempts(c: Context, decision: Extract<LimitDecision, { allowed: false }>) {
  c.header('Retry-After', String(decision.retryAfterSeconds))
  return c.json<ApiErrorBody>(
    {
      error: 'Demasiados intentos. Espera unos minutos y vuelve a probar.',
      code: 'too_many_attempts',
      retryAfterSeconds: decision.retryAfterSeconds,
    },
    429,
  )
}

async function readCredentials(c: Context): Promise<{ email: unknown; password: unknown }> {
  const body: unknown = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object') return { email: undefined, password: undefined }
  const { email, password } = body as { email?: unknown; password?: unknown }
  return { email, password }
}

export function authRoutes(deps: AuthDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  async function startSession(c: Context, user: { id: string; email: string }) {
    const token = await deps.accounts.createSession(user.id)
    setSessionCookie(c, deps, token, deps.now() + SESSION_TTL_MS)
    const info: SessionInfo = {
      authenticated: true,
      user: { id: user.id, email: user.email },
      signupOpen: deps.signupOpen,
    }
    return info
  }

  app.get('/session', (c) => {
    const user = c.get('user')
    return c.json<SessionInfo>({
      authenticated: user !== null,
      user: user ? { id: user.id, email: user.email } : null,
      signupOpen: deps.signupOpen,
    })
  })

  app.post('/register', async (c) => {
    if (!deps.signupOpen) {
      return c.json<ApiErrorBody>(
        { error: 'Ahora mismo no se pueden crear cuentas nuevas.', code: 'signup_closed' },
        403,
      )
    }
    const ip = clientIp(c)
    const decision = deps.limiters.signupByIp.check(ip, deps.now())
    if (!decision.allowed) return tooManyAttempts(c, decision)

    const body = await readCredentials(c)
    const email = checkEmail(body.email)
    const password = checkNewPassword(body.password)
    if (!email.ok || !password.ok) {
      const details = [email, password].flatMap((check) => (check.ok ? [] : [check.error]))
      return c.json<ApiErrorBody>(
        { error: details[0] ?? 'Revisa los datos.', code: 'bad_request', details },
        400,
      )
    }

    const hash = await hashPassword(password.value, deps.bcryptCost)
    const user = await deps.accounts.createUser(email.value, hash)
    if (user === 'email_taken') {
      return c.json<ApiErrorBody>(
        {
          error: 'Ya hay una cuenta con ese correo. Si es tuya, entra con tu contraseña.',
          code: 'email_taken',
        },
        409,
      )
    }
    deps.limiters.signupByIp.hit(ip, deps.now())
    return c.json<SessionInfo>(await startSession(c, user), 201)
  })

  app.post('/login', async (c) => {
    const ip = clientIp(c)
    const byIp = deps.limiters.loginByIp.check(ip, deps.now())
    if (!byIp.allowed) return tooManyAttempts(c, byIp)

    const body = await readCredentials(c)
    if (
      typeof body.email !== 'string' ||
      typeof body.password !== 'string' ||
      body.email.trim().length === 0 ||
      body.password.length === 0 ||
      body.password.length > 1024
    ) {
      return c.json<ApiErrorBody>(
        { error: 'Escribe tu correo y tu contraseña.', code: 'bad_request' },
        400,
      )
    }

    // A malformed email cannot belong to anyone: it fails like a wrong one.
    const email = checkEmail(body.email)
    const accountKey = email.ok ? email.value : normalizeEmail(body.email)
    const byAccount = deps.limiters.loginByAccount.check(accountKey, deps.now())
    if (!byAccount.allowed) return tooManyAttempts(c, byAccount)

    const user = email.ok ? await deps.accounts.findUserByEmail(email.value) : null
    const valid = await verifyPassword(body.password, user?.passwordHash ?? null, deps.bcryptCost)
    if (!user || !valid) {
      deps.limiters.loginByIp.hit(ip, deps.now())
      deps.limiters.loginByAccount.hit(accountKey, deps.now())
      return c.json<ApiErrorBody>(
        { error: 'El correo o la contraseña no son correctos.', code: 'wrong_credentials' },
        401,
      )
    }

    deps.limiters.loginByIp.clear(ip)
    deps.limiters.loginByAccount.clear(accountKey)
    await deps.accounts.recordLogin(user.id)
    return c.json<SessionInfo>(await startSession(c, user))
  })

  // «Salir» always works: without a session there is nothing to close.
  app.post('/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE)
    if (token) await deps.accounts.deleteSession(token)
    deleteCookie(c, SESSION_COOKIE, cookieOptions(deps.secureCookies))
    return c.body(null, 204)
  })

  return app
}
