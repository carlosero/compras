import { itemKey } from '../text'
import { CONNECTORS, DICTIONARY, FLAVORS, SHELF_WORDS } from './dictionary'
import { DEFAULT_SECTION, SECTION_IDS, type SectionId } from './index'

interface Phrase {
  words: string[]
  section: SectionId
}

interface Index {
  /** Single words, by key. */
  words: Map<string, SectionId>
  /** Phrases by their first word, the longest first. */
  phrases: Map<string, Phrase[]>
  flavors: Set<string>
  shelf: Set<string>
  connectors: Set<string>
}

/** The entries of a list written as «a, b, c». */
export function dictionaryEntries(text: string): string[] {
  return text
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

const keys = (text: string) => new Set(dictionaryEntries(text).map(itemKey))

let index: Index | undefined

/** The dictionary by key, built the first time it is needed. */
function dictionary(): Index {
  if (index) return index
  const words = new Map<string, SectionId>()
  const phrases = new Map<string, Phrase[]>()
  for (const section of SECTION_IDS) {
    for (const entry of dictionaryEntries(DICTIONARY[section])) {
      const parts = itemKey(entry).split(' ')
      const [first = ''] = parts
      if (parts.length === 1) {
        words.set(first, section)
        continue
      }
      const list = phrases.get(first) ?? []
      list.push({ words: parts, section })
      phrases.set(first, list)
    }
  }
  for (const list of phrases.values()) list.sort((a, b) => b.words.length - a.words.length)
  index = {
    words,
    phrases,
    flavors: keys(FLAVORS),
    shelf: keys(SHELF_WORDS),
    connectors: keys(CONNECTORS),
  }
  return index
}

/** The longest known phrase that starts before `cut`. */
function phrase(words: string[], cut: number, known: Index): SectionId | undefined {
  let best: Phrase | undefined
  for (let start = 0; start < cut; start++) {
    for (const candidate of known.phrases.get(words[start] ?? '') ?? []) {
      if (best && candidate.words.length <= best.words.length) break
      if (candidate.words.every((word, i) => words[start + i] === word)) {
        best = candidate
        break
      }
    }
  }
  return best?.section
}

/** The last known word; a flavor only when there is nothing else. */
function coreWord(words: string[], known: Index): SectionId | undefined {
  let core: SectionId | undefined
  let flavor: SectionId | undefined
  for (const word of words) {
    const section = known.words.get(word)
    if (section === undefined) continue
    if (known.flavors.has(word)) flavor = section
    else core = section
  }
  return core ?? flavor
}

function byWords(words: string[], known: Index): SectionId | undefined {
  if (words.length === 0) return undefined
  // What comes after «de», «para», «sin», «of»… describes the thing, which
  // comes before: «jugo de naranja», «pan para hot dog».
  let cut = words.findIndex((word, i) => i > 0 && known.connectors.has(word))
  if (cut < 0) cut = words.length
  return (
    phrase(words, cut, known) ??
    coreWord(words.slice(0, cut), known) ??
    // Nothing known before it: «bolsa de manzanas».
    byWords(words.slice(cut + 1), known)
  )
}

/**
 * The section of a name. In order: (1) what the list learned of it
 * (`learned`, by itemKey); (2) a shelf word (canned, frozen, in powder) means
 * Pasillos; (3) a known phrase («crema de cacahuate», «hot dog»); (4) the core
 * word: the last known word before a «de», «con», «para», «of»… (or of the
 * whole name), where flavors («fresa», «chocolate») only count when there is
 * nothing else («jugo de naranja», «orange juice» and «yogurt fresa» go by
 * jugo, juice and yogurt); (5) Pasillos.
 */
export function classify(name: string, learned?: ReadonlyMap<string, SectionId>): SectionId {
  const key = itemKey(name)
  if (!key) return DEFAULT_SECTION
  const remembered = learned?.get(key)
  if (remembered) return remembered
  const known = dictionary()
  const words = key.split(' ')
  if (words.some((word) => known.shelf.has(word))) return 'aisles'
  return byWords(words, known) ?? DEFAULT_SECTION
}
