import type { Context } from 'hono'
import type { ApiErrorBody } from '../../shared/api'
import type { z } from '../../shared/zod'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** An id from the path that is not a uuid does not exist: no need to ask Postgres. */
export function isUuid(value: string): boolean {
  return UUID.test(value)
}

export type Parsed<T> = { ok: true; data: T } | { ok: false; response: Response }

/** What came checked against `schema`, or the 400 to answer. */
function check<S extends z.ZodType>(c: Context, schema: S, input: unknown): Parsed<z.output<S>> {
  const result = schema.safeParse(input)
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
  return check(c, schema, body)
}

/**
 * The query parameters checked against `schema`, or the 400 to answer. A
 * repeated one arrives as an array: where a text is expected, it is not valid.
 */
export function readQuery<S extends z.ZodType>(c: Context, schema: S): Parsed<z.output<S>> {
  const params = Object.entries(c.req.queries()).map(([name, values]) => [
    name,
    values.length === 1 ? values[0] : values,
  ])
  return check(c, schema, Object.fromEntries(params))
}
