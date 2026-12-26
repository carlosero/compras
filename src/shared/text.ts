// Text rules shared by the client, the API and the MCP: how an entry is read
// and when two names are the same item.

/** Single spaces and no spaces at the ends. */
export function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** An item name as stored: single spaces and the first letter in capitals. */
export function cleanName(name: string): string {
  const text = collapse(name)
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Lowercase, without accents or signs, single spaces: «¡Plátano!» → «platano». */
export function plainText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * A simple root so that singular and plural meet: drop a final «s», then a
 * final «e», and turn a final «z» into «c» or a final «y» into «i»
 * (tomates = tomate, limones = limón, nueces = nuez, berries = berry).
 * Words of up to 3 letters stay as they are.
 */
function stem(word: string): string {
  if (word.length <= 3) return word
  let root = word
  if (root.endsWith('s')) root = root.slice(0, -1)
  if (root.length > 3 && root.endsWith('e')) root = root.slice(0, -1)
  if (root.endsWith('z')) root = `${root.slice(0, -1)}c`
  else if (root.endsWith('y')) root = `${root.slice(0, -1)}i`
  return root
}

/**
 * The identity of an item in a list: two names with the same key are the same
 * item («Plátanos» and «platano»). Also the key of what the list learns and of
 * the dictionary. Empty when the name has no letters or digits.
 */
export function itemKey(name: string): string {
  return plainText(name).split(' ').filter(Boolean).map(stem).join(' ')
}

export interface ParsedEntry {
  name: string
  /** Free text, empty when the entry does not bring one: «2», «1 galón», «500 g». */
  quantity: string
}

const NAME_MAX = 80
const QUANTITY_MAX = 30

const UNIT_WORDS = [
  // Spanish
  'g gr grs gramo kg kilo kilogramo lb lbs libra oz onza gal galon galón l lt lts litro ml',
  'mililitro paquete caja bolsa lata botella docena pieza pza pzas manojo rollo frasco sobre',
  'cartón carton charola bote',
  // English
  'pack box bag can bottle dozen jar bunch roll piece pound ounce gallon liter litre carton',
  'package',
].join(' ')

const UNITS = new Set(UNIT_WORDS.split(' ').map(itemKey))

/** Numbers written as words; «un», «una», «a»… alone mean just one, with no quantity. */
const NUMBER_WORDS: Record<string, string> = {
  un: '1',
  uno: '1',
  una: '1',
  a: '1',
  an: '1',
  one: '1',
  dos: '2',
  two: '2',
  tres: '3',
  three: '3',
  cuatro: '4',
  four: '4',
  cinco: '5',
  five: '5',
  seis: '6',
  six: '6',
  siete: '7',
  seven: '7',
  ocho: '8',
  eight: '8',
  nueve: '9',
  nine: '9',
  diez: '10',
  ten: '10',
  once: '11',
  eleven: '11',
  doce: '12',
  twelve: '12',
}
const SINGULAR_WORDS = new Set(['un', 'uno', 'una', 'a', 'an', 'one'])
/** «media docena», «medio kilo»: only before a unit («media crema» is a product). */
const HALF_WORDS = new Set(['medio', 'media', 'half'])

const NUMBER = /^(?:\d+(?:[.,]\d+)?|\d+\/\d+|[½¼¾⅓⅔])$/
/** The fraction of «1 1/2 kg» or «1 ½ kg», after the whole number. */
const LEADING_FRACTION = /^(?:\d+\/\d+|[½¼¾⅓⅔])/
const NUMBER_WITH_SUFFIX = /^(\d+(?:[.,]\d+)?|\d+\/\d+)(\p{L}+)$/u
const TRAILING_TIMES = /^(.+?)\s+[x×]\s?(\d+)$/i

function isUnit(word: string | undefined): word is string {
  return word !== undefined && UNITS.has(itemKey(word))
}

/** «2», «dos», «500g», «2x», «x2», as plainText leaves them. */
function isAmount(word: string): boolean {
  if (Object.hasOwn(NUMBER_WORDS, word) || /^x?\p{N}+$/u.test(word)) return true
  const suffix = word.match(/^\p{N}+(\p{L}+)$/u)?.[1]
  return suffix === 'x' || isUnit(suffix)
}

/**
 * If a text says how much and not what: «1 kg», «media docena», «2 kg de». A
 * unit without a number is a product («bolsas»), and so is a half without a
 * unit («half & half»).
 */
export function isOnlyQuantity(text: string): boolean {
  // «un kilo y medio»: the half goes after the unit.
  const plain = plainText(text).replace(/ y medi[oa](?= |$)/g, ' 1')
  const words = plain.split(' ')
  let hasAmount = false
  for (const [i, word] of words.entries()) {
    if (isAmount(word) || (HALF_WORDS.has(word) && isUnit(words[i + 1]))) hasAmount = true
    else if (!isUnit(word) && !/^(de|of|x)$/.test(word)) return false
  }
  return hasAmount
}

/** Words after the quantity, without a leading «de» or «of». */
function nameAfter(words: string[]): string {
  const [first, ...rest] = words
  if (first !== undefined && rest.length > 0 && /^(de|of)$/i.test(first)) return rest.join(' ')
  return words.join(' ')
}

/** The number a word means, if any. Every object has a «constructor»: only own keys count. */
function numberOf(word: string): string | undefined {
  if (HALF_WORDS.has(word)) return '1/2'
  return Object.hasOwn(NUMBER_WORDS, word) ? NUMBER_WORDS[word] : undefined
}

/**
 * What follows a number with its unit: the name, and before it maybe the half
 * of «un kilo y medio de carne», which is part of the quantity. Null when there
 * is no name.
 */
function readAfterUnit(quantity: string, words: string[]): ParsedEntry | null {
  const [and = '', half = ''] = words
  const hasHalf = /^y$/i.test(and) && /^medi[oa]$/i.test(half)
  const name = nameAfter(hasHalf ? words.slice(2) : words)
  if (!name) return null
  return { name, quantity: hasHalf ? `${quantity} ${and} ${half}` : quantity }
}

function readQuantity(text: string): ParsedEntry {
  const words = text.split(' ')
  const [first = '', second, ...rest] = words
  const lower = first.toLowerCase()

  // «1 1/2 kg de arroz», «1 ½ aguacates»: the rest is read from its fraction
  const fraction = /^\d+$/.test(first) ? second?.match(LEADING_FRACTION)?.[0] : undefined
  if (fraction !== undefined) {
    const { name, quantity } = readQuantity(words.slice(1).join(' '))
    if (quantity.startsWith(fraction)) return { name, quantity: `${first} ${quantity}` }
  }

  // «500g de carne», «2kg pollo», «2x huevos»
  const glued = first.match(NUMBER_WITH_SUFFIX)
  if (glued && second !== undefined) {
    const [, number = '', suffix = ''] = glued
    if (/^[x×]$/i.test(suffix)) return { name: nameAfter(words.slice(1)), quantity: number }
    if (isUnit(suffix)) {
      const read = readAfterUnit(`${number} ${suffix}`, words.slice(1))
      if (read) return read
    }
  }

  const number = NUMBER.test(first) ? first : numberOf(lower)
  if (number !== undefined && second !== undefined) {
    // «1 galón de leche», «una docena de huevos», «media docena de huevos»
    if (isUnit(second)) {
      const read = readAfterUnit(`${number} ${second}`, rest)
      if (read) return read
    }
    // «2 aguacates», «dos aguacates»; «una lechuga» is just one
    if (!HALF_WORDS.has(lower)) {
      return {
        name: nameAfter(words.slice(1)),
        quantity: SINGULAR_WORDS.has(lower) ? '' : number,
      }
    }
  }

  // «tortillas x3»
  const times = text.match(TRAILING_TIMES)
  if (times) return { name: times[1] ?? text, quantity: times[2] ?? '' }

  return { name: text, quantity: '' }
}

/** What separates entries: a line break, or a comma that is not a decimal one. */
export const ENTRY_SEPARATOR = /\n|,(?!\d)|(?<!\d),/

/**
 * Reads what is typed in «Añadir…»: several entries separated by commas or
 * line breaks, each with an optional quantity at the start («2 aguacates»,
 * «1 galón de leche») or a «x3» at the end. A comma between digits is a
 * decimal («1,5 kg de queso»).
 */
export function parseEntry(text: string): ParsedEntry[] {
  return text
    .split(ENTRY_SEPARATOR)
    .map(collapse)
    .filter(Boolean)
    .map((entry) => {
      const { name, quantity } = readQuantity(entry)
      return {
        name: cleanName(name).slice(0, NAME_MAX).trim(),
        quantity: collapse(quantity).slice(0, QUANTITY_MAX).trim(),
      }
    })
    .filter((entry) => itemKey(entry.name).length > 0)
}
