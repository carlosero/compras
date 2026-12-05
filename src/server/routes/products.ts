import { Hono } from 'hono'
import type { ProductsResponse } from '../../shared/products'
import type { Products } from '../domain/products'
import { type AppEnv, sessionUser } from './auth'

/** What the session's list learned: for the sections and the suggestions, also offline. */
export function productRoutes(products: Products): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/products', async (c) =>
    c.json<ProductsResponse>({ products: await products.list(sessionUser(c).listId) }),
  )

  return app
}
