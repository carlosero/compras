import { afterEach, describe, expect, it, vi } from 'vitest'
import { DAY_MS, scheduleCleanup } from './maintenance'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('scheduleCleanup', () => {
  it('runs every task at once and then once a day until stopped', async () => {
    vi.useFakeTimers()
    const run = vi.fn(async () => 0)
    const stop = scheduleCleanup([{ name: 'las sesiones caducadas', run }])
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(DAY_MS)
    expect(run).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(DAY_MS * 2)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('logs a task that fails and still runs the others', async () => {
    vi.useFakeTimers()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const second = vi.fn(async () => 3)
    const stop = scheduleCleanup([
      {
        name: 'los códigos vencidos',
        run: async () => {
          throw new Error('sin conexión')
        },
      },
      { name: 'los tokens caducados', run: second },
    ])
    await vi.advanceTimersByTimeAsync(0)
    expect(second).toHaveBeenCalledTimes(1)
    expect(errors).toHaveBeenCalledWith(
      'No se pudieron borrar los códigos vencidos:',
      'sin conexión',
    )
    stop()
  })
})
