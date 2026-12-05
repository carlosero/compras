import { describeError } from './errors'

export const DAY_MS = 24 * 60 * 60 * 1000

/** A cleanup job: expired sessions, OAuth codes and tokens… */
export interface CleanupTask {
  /** What it cleans, in Spanish, for the logs. */
  name: string
  /** Returns how many rows it removed. */
  run: () => Promise<number>
}

/**
 * Runs every task now and then once a day. A task that fails is logged and
 * retried on the next round; it never stops the server. Returns a stop function.
 */
export function scheduleCleanup(tasks: readonly CleanupTask[], everyMs = DAY_MS): () => void {
  const round = async () => {
    for (const task of tasks) {
      try {
        await task.run()
      } catch (error) {
        console.error(`No se pudieron borrar ${task.name}:`, describeError(error))
      }
    }
  }
  void round()
  const timer = setInterval(() => void round(), everyMs)
  timer.unref()
  return () => clearInterval(timer)
}
