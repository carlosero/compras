// What «Añadir…» suggests while typing: the names the list has had before.
// Pure, so it can be tested on its own and works offline with what the
// store knows.

import type { Item } from '../../shared/item'
import type { Product } from '../../shared/products'
import type { SectionId } from '../../shared/sections'
import { ENTRY_SEPARATOR, itemKey, parseEntry, plainText } from '../../shared/text'

/** How many suggestions at most. */
export const MAX_SUGGESTIONS = 8

export interface Suggestion {
  /** As it was written the last time it was added. */
  name: string
  section: SectionId
  /** Already pending in the list. */
  onList: boolean
}

export interface Suggestions {
  /** The quantity typed before the name («2 agu» → «2»): what is chosen takes it. */
  quantity: string
  options: Suggestion[]
}

const NONE: Suggestions = { quantity: '', options: [] }

// The plain names of a list of products, with a space in front so that
// « le» finds «le» at the start of any word. Made once per list.
const plainNames = new WeakMap<readonly Product[], string[]>()

function namesOf(products: readonly Product[]): string[] {
  let names = plainNames.get(products)
  if (!names) {
    names = products.map((product) => ` ${plainText(product.name)}`)
    plainNames.set(products, names)
  }
  return names
}

/** The most added first; between equals, the most recent. */
function byUse(a: Product, b: Product): number {
  if (a.timesAdded !== b.timesAdded) return b.timesAdded - a.timesAdded
  if (a.lastAddedAt === b.lastAddedAt) return 0
  return a.lastAddedAt < b.lastAddedAt ? 1 : -1
}

/**
 * The names the list has had that start like what is being typed, at the
 * beginning of any of their words and without accents or capitals («le»
 * finds «Leche» and «Café con leche»). Nothing while the text holds several
 * entries (a comma or a line break).
 */
export function suggest(
  text: string,
  products: readonly Product[],
  items: readonly Item[],
  limit = MAX_SUGGESTIONS,
): Suggestions {
  if (ENTRY_SEPARATOR.test(text)) return NONE
  const [entry] = parseEntry(text)
  const query = entry ? plainText(entry.name) : ''
  if (!entry || !query) return NONE

  const names = namesOf(products)
  const found = products.filter((_, index) => names[index]?.includes(` ${query}`)).sort(byUse)
  if (found.length === 0) return NONE

  const pending = new Set(
    items.filter((item) => item.boughtAt === null).map((item) => itemKey(item.name)),
  )
  return {
    quantity: entry.quantity,
    options: found.slice(0, limit).map((product) => ({
      name: product.name,
      section: product.section,
      onList: pending.has(itemKey(product.name)),
    })),
  }
}
