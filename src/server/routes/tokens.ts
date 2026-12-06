import { Hono } from 'hono'
import type { ApiErrorBody } from '../../shared/api'
import {
  type CreatedTokenResponse,
  createTokenBodySchema,
  MAX_TOKENS_PER_ACCOUNT,
  type TokensResponse,
} from '../../shared/tokens'
import type { PersonalTokens } from '../domain/tokens'
import { type AppEnv, sessionUser } from './auth'
import { isUuid, readBody } from './request'

/** The personal tokens of the session's account (Ajustes › Tokens personales). */
export function tokenRoutes(tokens: PersonalTokens): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/tokens', async (c) =>
    c.json<TokensResponse>({ tokens: await tokens.list(sessionUser(c).id) }),
  )

  app.post('/tokens', async (c) => {
    const body = await readBody(c, createTokenBodySchema)
    if (!body.ok) return body.response
    const created = await tokens.create(sessionUser(c).id, body.data.name)
    if (created === 'too_many') {
      return c.json<ApiErrorBody>(
        {
          error: `Ya tienes ${MAX_TOKENS_PER_ACCOUNT} tokens. Revoca alguno que ya no uses.`,
          code: 'too_many_tokens',
        },
        409,
      )
    }
    return c.json<CreatedTokenResponse>(created, 201)
  })

  app.delete('/tokens/:id', async (c) => {
    const id = c.req.param('id')
    if (!isUuid(id) || !(await tokens.revoke(sessionUser(c).id, id))) {
      return c.json<ApiErrorBody>({ error: 'Ese token ya no existe.', code: 'not_found' }, 404)
    }
    return c.body(null, 204)
  })

  return app
}
