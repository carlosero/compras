import type { MiddlewareHandler } from 'hono'
import { isTimeZone, TIME_ZONE_HEADER } from '../../shared/timezone'
import type { Lists } from '../domain/list'
import { type AppEnv, sessionUser } from './auth'

/**
 * The app says the time zone of the device in a header, and the list keeps it
 * before the request is attended: what it marks already counts on its day.
 * Without one, or with one that is not valid, the list stays with what it had.
 * It goes behind requireSession().
 */
export function rememberTimeZone(lists: Lists): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const timeZone = c.req.header(TIME_ZONE_HEADER)
    if (timeZone !== undefined && isTimeZone(timeZone)) {
      await lists.setTimeZone(sessionUser(c).listId, timeZone)
    }
    return next()
  }
}
