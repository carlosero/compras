// How the names that come from outside the app (Claude, through the MCP) are
// matched with the list: an item by its name or id, a section by its id or
// its label.

import type { Item } from './item'
import { SECTIONS, type SectionId } from './sections'
import { itemKey } from './text'

/** What a name points to in a list. */
export type ItemMatch =
  | { kind: 'found'; item: Item }
  | { kind: 'ambiguous'; candidates: Item[] }
  | { kind: 'not_found' }

/**
 * The item a name (or an id) means. The same name with other capitals,
 * accents or plural is the same item (`itemKey`). A name that is only part of
 * one («cilantro» for «Cilantro fresco», in any order) means it when it is the
 * only item that has those words; if several have them, none is chosen and
 * they come back as candidates.
 */
export function findItem(items: readonly Item[], ref: string): ItemMatch {
  const text = ref.trim()
  const byId = items.find((item) => item.id === text.toLowerCase())
  if (byId) return { kind: 'found', item: byId }

  const key = itemKey(text)
  if (!key) return { kind: 'not_found' }
  const exact = items.find((item) => itemKey(item.name) === key)
  if (exact) return { kind: 'found', item: exact }

  const words = key.split(' ')
  const partial = items.filter((item) => {
    const own = new Set(itemKey(item.name).split(' '))
    return words.every((word) => own.has(word))
  })
  const [only] = partial
  if (only && partial.length === 1) return { kind: 'found', item: only }
  if (partial.length > 1) return { kind: 'ambiguous', candidates: partial }
  return { kind: 'not_found' }
}

/** A section by its id or its label, in any case, singular or plural («carne», «Meat»). */
export function findSection(text: string): SectionId | null {
  const key = itemKey(text)
  if (!key) return null
  const section = SECTIONS.find(
    (candidate) => itemKey(candidate.id) === key || itemKey(candidate.label) === key,
  )
  return section?.id ?? null
}
