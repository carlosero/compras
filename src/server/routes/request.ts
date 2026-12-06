import type { Context } from 'hono'
import type { ApiErrorBody } from '../../shared/api'
import type { z } from '../../shared/zod'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** An id from the path that is not a uuid does not exist: no need to ask Postgres. */
export function isUuid(value: string): boolean {
  return UUID.test(value)
}

export type Parsed<T> = { ok: true; data: T } | { ok: false; response: Response }

/** The JSON body checked against `schema`, or the 400 to answer. */
export async function readBody<S extends z.ZodType>(
  c: Context,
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
