import type { SectionId } from './sections'
import { itemKey } from './text'

/** What a list learned of a name it has had: its section, how often and when. */
export interface Product {
  /** As it was written the last time. */
  name: string
  section: SectionId
  timesAdded: number
  /** ISO 8601. */
  lastAddedAt: string
}

export interface ProductsResponse {
  /** The last one added first. */
  products: Product[]
}

/** What a list remembers at most; past it, the automatic ones added longest ago go first. */
export const MAX_PRODUCTS_PER_LIST = 2000

/** The learned sections by itemKey, as classify takes them. */
export function learnedSections(products: readonly Product[]): Map<string, SectionId> {
  return new Map(products.map((product) => [itemKey(product.name), product.section]))
}
