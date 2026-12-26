// The list as this device keeps it, per account (see ../storage.ts): the
// last copy known from the server with what the list learned, to open and
// paint at once, also without a network; and the outbox, the changes made
// here that the server has not confirmed yet, in order. What is read back is
// checked: anything that does not look right is left aside, as if it had not
// been kept.

import type { ListSnapshot } from '../../shared/item'
import type { Product } from '../../shared/products'
import { SECTION_IDS } from '../../shared/sections'
import { z } from '../../shared/zod'
import { accountKey, type KeyValueStorage, readJson, writeJson } from '../storage'
import type { ListOp } from './ops'

/** A change waiting to be sent; `seq` keeps their order. */
export interface Queued {
  seq: number
  op: ListOp
}

export interface SavedList {
  base: ListSnapshot
  products: Product[]
  queue: Queued[]
}

const section = z.enum(SECTION_IDS)
const time = z.string()

const itemSchema = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.string(),
  section,
  boughtAt: time.nullable(),
  createdAt: time,
  updatedAt: time,
})

const seenSchema = itemSchema.pick({ name: true, quantity: true, section: true, boughtAt: true })

const listSchema = z.object({
  base: z.object({ revision: z.number().int().nonnegative(), items: z.array(itemSchema) }),
  products: z.array(
    z.object({ name: z.string(), section, timesAdded: z.number().int(), lastAddedAt: time }),
  ),
})

const entrySchema = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.string().optional(),
  section: section.optional(),
  boughtAt: time.nullable().optional(),
  createdAt: time.optional(),
  guess: section.optional(),
})

const opSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('add'), at: time, entries: z.array(entrySchema) }),
  z.object({
    kind: z.literal('update'),
    at: time,
    id: z.string(),
    patch: z.object({
      name: z.string().optional(),
      quantity: z.string().optional(),
      section: section.optional(),
      bought: z.boolean().optional(),
    }),
    // Not in what an older version of the app left waiting.
    item: seenSchema.optional(),
  }),
  z.object({ kind: z.literal('remove'), id: z.string() }),
  z.object({ kind: z.literal('clear'), scope: z.enum(['bought', 'all']) }),
])

const queueSchema = z.array(z.object({ seq: z.number().int(), op: opSchema }))

const LIST = 'list'
const OUTBOX = 'outbox'

/** What this device kept of the account's list; null if nothing. */
export function readSaved(storage: KeyValueStorage | null, account: string): SavedList | null {
  const list = listSchema.safeParse(readJson(storage, accountKey(account, LIST))).data
  const queue: Queued[] | undefined = queueSchema.safeParse(
    readJson(storage, accountKey(account, OUTBOX)),
  ).data
  if (!list && !queue?.length) return null
  return {
    base: list?.base ?? { revision: 0, items: [] },
    products: list?.products ?? [],
    queue: queue ?? [],
  }
}

/** Keeps the last copy from the server and what the list learned. */
export function saveList(
  storage: KeyValueStorage | null,
  account: string,
  list: Pick<SavedList, 'base' | 'products'>,
): void {
  writeJson(storage, accountKey(account, LIST), { base: list.base, products: list.products })
}

/** Keeps the changes waiting to be sent. */
export function saveQueue(storage: KeyValueStorage | null, account: string, queue: Queued[]): void {
  writeJson(storage, accountKey(account, OUTBOX), queue)
}
