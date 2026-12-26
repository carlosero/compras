import { SECTION_IDS, type SectionId } from './sections'
import { cleanName, collapse, itemKey } from './text'
import { z } from './zod'

export const ITEM_NAME_MAX = 80
export const ITEM_QUANTITY_MAX = 30
export const MAX_ITEMS_PER_LIST = 500
export const MAX_ITEMS_PER_REQUEST = 50

export interface Item {
  id: string
  name: string
  /** Free text; empty when there is none. */
  quantity: string
  section: SectionId
  /** ISO 8601; null while pending. */
  boughtAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ListSnapshot {
  /** Goes up with every change of the list. */
  revision: number
  items: Item[]
}

/** What adding did: a new item, a new quantity, back to pending, or nothing. */
export type AddOutcome = 'added' | 'updated' | 'restored' | 'unchanged'

export interface AddResult {
  item: Item
  outcome: AddOutcome
}

export interface AddItemsResponse {
  revision: number
  results: AddResult[]
}

export interface UpdateItemResponse {
  revision: number
  /** Null: it is no longer in the list, and its purchase was kept (see `item` in the body). */
  item: Item | null
  /**
   * Whether it changed the list. If the revision is another one than this
   * explains, something else changed too, and the whole list is needed.
   */
  changed: boolean
}

export interface RemoveItemResponse {
  revision: number
  /** As in UpdateItemResponse. */
  changed: boolean
}

export type ClearScope = 'bought' | 'all'

export interface ClearListResponse {
  revision: number
  removed: number
}

const NUL = '\u0000'
const withoutNul = (text: string) => !text.includes(NUL)
const NUL_MESSAGE = 'El texto lleva un carácter que no se puede guardar.'

const nameSchema = z
  .string()
  .refine(withoutNul, NUL_MESSAGE)
  .transform(cleanName)
  .pipe(
    z
      .string()
      .min(1, 'Escribe un nombre.')
      .max(ITEM_NAME_MAX, `El nombre puede tener como mucho ${ITEM_NAME_MAX} caracteres.`)
      .refine((name) => itemKey(name).length > 0, 'El nombre necesita alguna letra o número.'),
  )

const quantitySchema = z
  .string()
  .refine(withoutNul, NUL_MESSAGE)
  .transform(collapse)
  .pipe(
    z
      .string()
      .max(
        ITEM_QUANTITY_MAX,
        `La cantidad puede tener como mucho ${ITEM_QUANTITY_MAX} caracteres.`,
      ),
  )

const sectionSchema = z.enum(SECTION_IDS, 'Esa sección no existe.')

const timestampSchema = z.iso.datetime({ offset: true, error: 'La fecha no es válida.' })

export const addItemSchema = z.object({
  /** Made by the client, so a retry does not add twice and «Deshacer» brings the same item back. */
  id: z.uuid('El id del artículo no es válido.').optional(),
  name: nameSchema,
  /** Empty or missing: a duplicate keeps its quantity. */
  quantity: quantitySchema.optional(),
  /** Missing: the list chooses. */
  section: sectionSchema.optional(),
  /** Only when it creates the item («Deshacer» of something bought). */
  boughtAt: timestampSchema.nullable().optional(),
  /** Only when it creates the item, so «Deshacer» puts it back in its place. */
  createdAt: timestampSchema.optional(),
})

export const addItemsBodySchema = z.object({
  items: z
    .array(addItemSchema)
    .min(1, 'Añade al menos un artículo.')
    .max(MAX_ITEMS_PER_REQUEST, `Como mucho ${MAX_ITEMS_PER_REQUEST} artículos a la vez.`),
})

export const updateItemBodySchema = z.object({
  name: nameSchema.optional(),
  quantity: quantitySchema.optional(),
  section: sectionSchema.optional(),
  bought: z.boolean().optional(),
  /**
   * When it was done on the device: a change made without signal can arrive
   * hours later. Optional because an older version of the app does not send it.
   */
  at: timestampSchema.optional(),
  /**
   * How the item looks on the device after the change. Someone else can have
   * removed it meanwhile: with this, what was bought still goes to the history,
   * without coming back to the list. Without it, a removed item is a 404.
   * `boughtAt` when it goes back to pending is when it had been bought: that
   * purchase is the one taken back, and no other.
   */
  item: z
    .object({
      name: nameSchema,
      quantity: quantitySchema,
      section: sectionSchema,
      boughtAt: timestampSchema.nullable(),
    })
    .optional(),
})

export const clearListBodySchema = z.object({
  scope: z.enum(['bought', 'all'], 'Indica «bought» o «all».'),
})

/** What the client sends to add (before cleaning). */
export type AddItemInput = z.input<typeof addItemSchema>
/** An entry to add, clean and valid. */
export type AddItemEntry = z.output<typeof addItemSchema>
/** What the client sends to change an item (before cleaning). */
export type UpdateItemBody = z.input<typeof updateItemBodySchema>
/** Only what changes of the item; when it was done and how it was left go apart. */
export type ItemPatch = Omit<z.output<typeof updateItemBodySchema>, 'at' | 'item'>
/** An item as the device had it after a change, in case it is no longer in the list. */
export type SeenItem = NonNullable<z.output<typeof updateItemBodySchema>['item']>

/**
 * Adding a name that is already in the list never repeats it: a bought item
 * goes back to pending (with the new quantity, if any), and a pending one only
 * takes the new quantity.
 */
export function planAdd(
  existing: Pick<Item, 'quantity' | 'boughtAt'>,
  quantity: string,
): { outcome: Exclude<AddOutcome, 'added'>; quantity: string } {
  if (existing.boughtAt !== null) {
    return { outcome: 'restored', quantity: quantity || existing.quantity }
  }
  if (quantity && quantity !== existing.quantity) return { outcome: 'updated', quantity }
  return { outcome: 'unchanged', quantity: existing.quantity }
}

/** Order of arrival: the first one added goes first. */
export function compareByArrival(a: Item, b: Item): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}
