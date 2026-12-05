import { type Context, Hono } from 'hono'
import type { ApiErrorBody } from '../../shared/api'
import {
  type AddItemsResponse,
  addItemsBodySchema,
  type ClearListResponse,
  clearListBodySchema,
  type ListSnapshot,
  MAX_ITEMS_PER_LIST,
  type RemoveItemResponse,
  type UpdateItemResponse,
  updateItemBodySchema,
} from '../../shared/item'
import type { z } from '../../shared/zod'
import type { Lists } from '../domain/list'
import { type AppEnv, sessionUser } from './auth'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Parsed<T> = { ok: true; data: T } | { ok: false; response: Response }

/** The JSON body checked against `schema`, or the 400 to answer. */
async function readBody<S extends z.ZodType>(
  c: Context<AppEnv>,
  schema: S,
): Promise<Parsed<z.output<S>>> {
  const body: unknown = await c.req.json().catch(() => undefined)
  if (body === undefined) {
    return {
      ok: false,
      response: c.json<ApiErrorBody>(
        { error: 'No se entendió la petición: se esperaba JSON.', code: 'bad_request' },
        400,
      ),
    }
  }
  const result = schema.safeParse(body)
  if (!result.success) {
    const details = [...new Set(result.error.issues.map((issue) => issue.message))]
    return {
      ok: false,
      response: c.json<ApiErrorBody>(
        { error: details[0] ?? 'Revisa los datos.', code: 'bad_request', details },
        400,
      ),
    }
  }
  return { ok: true, data: result.data }
}

function notFound(c: Context<AppEnv>) {
  return c.json<ApiErrorBody>(
    { error: 'Ese artículo ya no está en la lista.', code: 'not_found' },
    404,
  )
}

/** «"7"» for revision 7: the list changes, the ETag changes. */
function etag(revision: number): string {
  return `"${revision}"`
}

function matches(ifNoneMatch: string | undefined, tag: string): boolean {
  if (!ifNoneMatch) return false
  return ifNoneMatch.split(',').some((value) => value.trim().replace(/^W\//, '') === tag)
}

/** The list of the session's account: /list, /list/clear and /items. */
export function listRoutes(lists: Lists): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/list', async (c) => {
    const { listId } = sessionUser(c)
    const ifNoneMatch = c.req.header('if-none-match')
    if (ifNoneMatch) {
      const tag = etag(await lists.revision(listId))
      if (matches(ifNoneMatch, tag)) {
        c.header('ETag', tag)
        return c.body(null, 304)
      }
    }
    const snapshot = await lists.snapshot(listId)
    c.header('ETag', etag(snapshot.revision))
    return c.json<ListSnapshot>(snapshot)
  })

  app.post('/list/clear', async (c) => {
    const body = await readBody(c, clearListBodySchema)
    if (!body.ok) return body.response
    return c.json<ClearListResponse>(await lists.clear(sessionUser(c).listId, body.data.scope))
  })

  app.post('/items', async (c) => {
    const body = await readBody(c, addItemsBodySchema)
    if (!body.ok) return body.response
    const result = await lists.addItems(sessionUser(c).listId, body.data.items)
    if (result === 'list_full') {
      return c.json<ApiErrorBody>(
        {
          error: `La lista ya tiene ${MAX_ITEMS_PER_LIST} artículos. Quita lo comprado para hacer sitio.`,
          code: 'list_full',
        },
        409,
      )
    }
    return c.json<AddItemsResponse>(result)
  })

  app.patch('/items/:id', async (c) => {
    const id = c.req.param('id')
    if (!UUID.test(id)) return notFound(c)
    const body = await readBody(c, updateItemBodySchema)
    if (!body.ok) return body.response
    const result = await lists.updateItem(sessionUser(c).listId, id, body.data)
    if (result === 'not_found') return notFound(c)
    if (result === 'name_taken') {
      return c.json<ApiErrorBody>(
        { error: `Ya hay «${body.data.name}» en la lista.`, code: 'name_taken' },
        409,
      )
    }
    return c.json<UpdateItemResponse>(result)
  })

  // Idempotent: removing what is not there (or is not yours) changes nothing.
  app.delete('/items/:id', async (c) => {
    const { listId } = sessionUser(c)
    const id = c.req.param('id')
    if (!UUID.test(id))
      return c.json<RemoveItemResponse>({ revision: await lists.revision(listId) })
    return c.json<RemoveItemResponse>(await lists.removeItem(listId, id))
  })

  return app
}
