import { Hono } from 'hono'
import {
  MAX_PRODUCT_PURCHASES,
  type MonthHistoryResponse,
  monthOf,
  monthQuerySchema,
  type ProductHistoryResponse,
  periodOf,
  productQuerySchema,
} from '../../shared/purchases'
import type { History } from '../domain/history'
import { type AppEnv, sessionUser } from './auth'
import { readQuery } from './request'

/** What the session's list has bought: a month, and the detail of a product. */
export function historyRoutes(history: History): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/purchases', async (c) => {
    const query = readQuery(c, monthQuerySchema)
    if (!query.ok) return query.response
    const { listId } = sessionUser(c)
    const currentMonth = monthOf(await history.today(listId))
    const month = query.data.month ?? currentMonth
    const [summary, firstMonth] = await Promise.all([
      history.period(listId, periodOf(month)),
      history.firstMonth(listId),
    ])
    return c.json<MonthHistoryResponse>({ ...summary, month, currentMonth, firstMonth })
  })

  app.get('/purchases/product', async (c) => {
    const query = readQuery(c, productQuerySchema)
    if (!query.ok) return query.response
    const { listId } = sessionUser(c)
    const wanted = 'name' in query.data ? query.data : { search: [query.data.search] }
    const [today, firstMonth, detail] = await Promise.all([
      history.today(listId),
      history.firstMonth(listId),
      history.product(listId, wanted, { limit: MAX_PRODUCT_PURCHASES }),
    ])
    // Before the first purchase nothing was kept: a 0 there would be made up.
    const months = detail.months.filter(({ month }) => firstMonth !== null && month >= firstMonth)
    return c.json<ProductHistoryResponse>({ ...detail, months, today })
  })

  return app
}
