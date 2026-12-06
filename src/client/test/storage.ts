import type { KeyValueStorage } from '../storage'

/** A localStorage of its own for a test, that can also be read whole. */
export function memoryStorage(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)]))
  const storage: KeyValueStorage & { contents(): Record<string, unknown> } = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, String(value))
    },
    removeItem: (key) => {
      data.delete(key)
    },
    key: (index) => [...data.keys()][index] ?? null,
    get length() {
      return data.size
    },
    contents: () =>
      Object.fromEntries([...data].map(([key, value]) => [key, JSON.parse(value) as unknown])),
  }
  return storage
}
