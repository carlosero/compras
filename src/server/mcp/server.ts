// The MCP tools: the list of one account, for Claude. They work through the
// domain layer, like the API (no SQL of their own), and answer in Spanish:
// a text for the model and the same as data (structuredContent).

import { type CallToolResult, McpServer } from '@modelcontextprotocol/server'
import {
  type AddOutcome,
  addItemsBodySchema,
  type Item,
  MAX_ITEMS_PER_LIST,
  MAX_ITEMS_PER_REQUEST,
} from '../../shared/item'
import { findSection } from '../../shared/match'
import {
  dayLabel,
  daySchema,
  everyDaysLabel,
  MIN_DAYS_FOR_AVERAGE,
  monthLabel,
  monthOf,
  monthSchema,
  type Period,
  type PeriodSummary,
  type ProductTimes,
  type PurchaseEntry,
  periodOf,
} from '../../shared/purchases'
import { SECTIONS, type SectionId, sectionLabel } from '../../shared/sections'
import { collapse, itemKey, parseEntry } from '../../shared/text'
import { APP_VERSION } from '../../shared/version'
import { z } from '../../shared/zod'
import type { SessionUser } from '../domain/accounts'
import type { History } from '../domain/history'
import type { ByName, Lists, MarkOutcome } from '../domain/list'
import { CORRECTION_WINDOW_MS } from '../domain/purchases'
import { describeError } from '../errors'

/** What the model reads when it connects: the sections and how to name things. */
export const MCP_INSTRUCTIONS = [
  'Es la lista de compras de la persona que te conectó. Lo que cambies aparece en su app en unos segundos.',
  '',
  'Cada artículo va en una de cuatro secciones, en el orden en que se recorre la tienda:',
  '- Produce: frutas, verduras y hierbas frescas (aguacates, cilantro, manzanas).',
  '- Dairy: lácteos y huevos (leche, yogurt, queso, mantequilla, huevos).',
  '- Carnes: carne, pollo, pescado y embutidos (pechuga de pollo, carne molida, jamón).',
  '- Pasillos: todo lo demás (pan, café, arroz, latas, congelados, limpieza).',
  '',
  'Al añadir, no indiques la sección: la lista la elige sola y aprende de las correcciones de la persona. Indícala solo si la persona la dice. Escribe el nombre sin la cantidad, y la cantidad aparte («2», «1 kg», «una docena»).',
  'Para marcar, desmarcar o quitar, nombra los artículos como están en la lista (no importan mayúsculas, acentos ni plurales). Si un nombre no está o coincide con varios, ese no se toca y la respuesta lo dice: pregunta cuál es o usa el nombre exacto.',
  'Si la persona dice que ya compró algo que no estaba en la lista, mark_bought con «addMissing: true» lo apunta como comprado. Para deshacer algo apuntado por error, primero mark_bought con «bought: false» (antes de 12 horas borra también la compra) y después remove_items; solo con remove_items, la compra se queda en el historial.',
  '«¿Qué me falta?» es list_items (por defecto, lo pendiente). «¿Cuánto café compré este mes?», «¿cada cuánto compro mantequilla?» o «¿qué fue lo que más compré en noviembre?» son purchase_history, que cuenta veces, no unidades. No consultes ni menciones lo comprado ni el historial si la persona no pregunta por ello. Vaciar la lista entera no se puede deshacer: hazlo solo si la persona lo pide.',
].join('\n')

export interface ToolDeps {
  lists: Lists
  history: History
  now: () => number
}

const SECTION_NAMES = SECTIONS.map((section) => section.label).join(', ')

const sectionInput = z
  .string()
  .max(40)
  .describe(`${SECTION_NAMES} (también su id: ${SECTIONS.map((s) => s.id).join(', ')}).`)

const namesInput = z
  .array(z.string().max(200))
  .min(1)
  .max(MAX_ITEMS_PER_REQUEST)
  .describe(
    'Los artículos, por su nombre como está en la lista (sin importar mayúsculas, acentos ni plurales) o por su id.',
  )

/** mark_bought can add what is missing, so here a name can say more than which item it is. */
const boughtInput = namesInput.describe(
  'Un artículo por texto, por su nombre como está en la lista (sin importar mayúsculas, acentos ni plurales) o por su id. Un nombre que es parte de otro marca ese otro: «leche» marca «Leche de almendra» si es lo único de la lista con esa palabra. Si no es eso lo que se compró, usa el nombre completo, tal como se quiere apuntar («Leche entera»).',
)

const itemOutput = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.string(),
  section: z.string(),
  bought: z.boolean(),
})

const unmatchedOutput = {
  notFound: z.array(z.string()),
  ambiguous: z.array(z.object({ name: z.string(), candidates: z.array(z.string()) })),
}

type ItemOutput = z.infer<typeof itemOutput>

function toOutput(item: Item): ItemOutput {
  return {
    id: item.id,
    name: item.name,
    quantity: item.quantity,
    section: sectionLabel(item.section),
    bought: item.boughtAt !== null,
  }
}

/** «Aguacates · 2», as the app shows it. */
function itemText(item: Item): string {
  return item.quantity ? `${item.name} · ${item.quantity}` : item.name
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function result(text: string, structuredContent: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent }
}

function failure(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

function unknownSection(text: string): CallToolResult {
  return failure(
    `«${text}» no es una sección. Usa ${SECTION_NAMES} (o deja que la lista la elija).`,
  )
}

/** A tool never shows what failed inside: it says so in plain words and the log keeps the rest. */
async function guard(tool: string, run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run()
  } catch (error) {
    console.error(`Error en la herramienta ${tool} del MCP:`, describeError(error))
    return failure('Algo salió mal en el servidor. Vuelve a intentarlo en un momento.')
  }
}

/** In the order of the store, and in order of arrival within each section. */
function bySection(items: Item[]): Item[] {
  return SECTIONS.flatMap((section) => items.filter((item) => item.section === section.id))
}

type Status = 'pending' | 'bought' | 'all'

function listText(pending: Item[], bought: Item[], status: Status, only: SectionId | null) {
  const where = only ? ` en ${sectionLabel(only)}` : ''
  if (pending.length + bought.length === 0) {
    if (status === 'pending') return `No falta nada: no hay nada pendiente${where}.`
    if (status === 'bought') return `No hay nada comprado${where}.`
    return only ? `No hay nada en ${sectionLabel(only)}.` : 'La lista está vacía.'
  }
  const blocks: string[] = []
  if (status !== 'bought') {
    if (pending.length === 0) {
      blocks.push(`No hay nada pendiente${where}.`)
    } else if (only) {
      blocks.push([`Pendiente${where} (${pending.length})`, ...pending.map(line)].join('\n'))
    } else {
      blocks.push(`Pendiente (${pending.length})`)
      for (const section of SECTIONS) {
        const own = pending.filter((item) => item.section === section.id)
        if (own.length > 0) blocks.push([section.label, ...own.map(line)].join('\n'))
      }
    }
  }
  if (status !== 'pending' && bought.length > 0) {
    blocks.push([`Comprado${where} (${bought.length})`, ...bought.map(line)].join('\n'))
  }
  return blocks.join('\n\n')
}

function line(item: Item): string {
  return `- ${itemText(item)}`
}

/** What adding did, as the model hears it. */
type AddedOutcome = Exclude<AddOutcome, 'restored'>

/**
 * An item that was bought and is asked for again is simply added: it happens
 * on every trip to the store, so the model is not told (and does not tell).
 */
function addedOutcome(outcome: AddOutcome): AddedOutcome {
  return outcome === 'restored' ? 'added' : outcome
}

const ADDED: Record<AddedOutcome, string> = {
  added: 'Añadido',
  updated: 'Ya estaba; cantidad actualizada',
  unchanged: 'Ya estaba en la lista',
}

function notInListText(texts: string[]): string {
  return `No está en la lista: ${texts.join(', ')}`
}

/** With addMissing: why it was not added either. They can have commas: each one goes in quotes. */
function notAddedText(texts: string[]): string {
  const quoted = texts.map((text) => `«${text}»`).join(', ')
  return `No se marcó ni se apuntó: ${quoted}. Cada texto es un solo artículo, sin comas y con su nombre, no solo la cantidad: repítelo con la cantidad delante, como en «1 kg de arroz».`
}

/** The lines for what was not found or was ambiguous, after the ones that worked. */
function byNameText<Outcome extends string>(
  results: ByName<Outcome>[],
  headings: Record<Outcome, string>,
  notFoundText: (texts: string[]) => string = notInListText,
): string {
  const lines: string[] = []
  for (const [outcome, heading] of Object.entries(headings) as [Outcome, string][]) {
    const names = [
      ...new Set(
        results.flatMap((r) => (r.outcome === outcome && 'item' in r ? [r.item.name] : [])),
      ),
    ]
    if (names.length > 0) lines.push(`${heading}: ${names.join(', ')}`)
  }
  const missing = results.flatMap((r) => (r.outcome === 'not_found' ? [r.ref.trim()] : []))
  if (missing.length > 0) lines.push(notFoundText(missing))
  for (const r of results) {
    if (r.outcome === 'ambiguous' && 'candidates' in r) {
      const names = r.candidates.map((item) => item.name).join(', ')
      lines.push(`«${r.ref.trim()}» coincide con varios y no se tocó: ${names}`)
    }
  }
  return lines.join('\n')
}

function unmatchedData<Outcome extends string>(results: ByName<Outcome>[]) {
  return {
    notFound: results.flatMap((r) => (r.outcome === 'not_found' ? [r.ref.trim()] : [])),
    ambiguous: results.flatMap((r) =>
      r.outcome === 'ambiguous' && 'candidates' in r
        ? [{ name: r.ref.trim(), candidates: r.candidates.map((item) => item.name) }]
        : [],
    ),
  }
}

function namesWith<Outcome extends string>(results: ByName<Outcome>[], outcome: Outcome): string[] {
  return [
    ...new Set(results.flatMap((r) => (r.outcome === outcome && 'item' in r ? [r.item.name] : []))),
  ]
}

/**
 * What was already bought is a retry, or what was bought another time and is
 * bought again: past the time to correct a purchase, it is another time.
 */
function boughtEarlier(
  results: ByName<MarkOutcome>[],
  now: number,
): ByName<MarkOutcome | 'earlier'>[] {
  return results.map((r) => {
    if (r.outcome !== 'unchanged' || r.item.boughtAt === null) return r
    const elapsed = now - Date.parse(r.item.boughtAt)
    return elapsed < CORRECTION_WINDOW_MS ? r : { ...r, outcome: 'earlier' as const }
  })
}

const MAX_SEARCH_TEXTS = 10
/** The most an answer of purchase_history brings; past it, it says how many are left out. */
const MAX_PRODUCTS = 30
const MAX_PURCHASES = 50

const productOutput = z.object({
  name: z.string(),
  section: z.string(),
  times: z.number().int(),
  lastBoughtOn: z.string(),
  everyDays: z.number().int().nullable(),
})

const productsOutput = {
  times: z.number().int().describe('Veces que se compró, no unidades.'),
  products: z.array(productOutput),
  moreProducts: z.number().int().describe('Productos que quedaron fuera de la respuesta.'),
}

const historyOutput = z.object({
  today: z.string().describe('Hoy, en la zona horaria de la persona.'),
  from: z.string().nullable().describe('null: desde la primera compra.'),
  to: z.string().nullable().describe('null: sin final.'),
  historyStart: z.string().nullable().describe('El mes de la primera compra; null: no hay.'),
  ...productsOutput,
  detail: z
    .object({
      everyDays: z
        .number()
        .int()
        .nullable()
        .describe(
          'Promedio de días entre compras, de los últimos 12 meses; null: aún no hay. Con varios productos, el de todos los que llevan lo buscado, juntos: el de cada uno va en «products».',
        ),
      lastBoughtOn: z.string().nullable(),
      months: z.array(z.object({ month: z.string(), times: z.number().int() })),
      purchases: z.array(
        z.object({ name: z.string(), quantity: z.string(), boughtOn: z.string() }),
      ),
      morePurchases: z.number().int(),
      allTime: z
        .object({ ...productsOutput, lastBoughtOn: z.string() })
        .optional()
        .describe('Sin compras en el periodo, las que hay en todo el historial.'),
    })
    .optional()
    .describe('Solo con «search».'),
})

type HistoryOutput = z.infer<typeof historyOutput>
type ProductOutput = z.infer<typeof productOutput>
type DetailOutput = HistoryOutput & Required<Pick<HistoryOutput, 'detail'>>

/** The period of a question: as the queries take it, as data and in words. */
interface AskedPeriod {
  /** Without it, the whole history. */
  query?: Period
  from: string | null
  to: string | null
  /** With its preposition: «en noviembre de 2026», «del 1 de… al 5 de…». */
  label: string
  /** All of it is after today. */
  future: boolean
}

/** «noviembre de 2026» */
function monthText(month: string): string {
  return monthLabel(month).toLowerCase().replace(' ', ' de ')
}

function periodText(from: string | null, to: string | null, today: string): string {
  const day = (value: string) => `${dayLabel(value)}${value === today ? ' (hoy)' : ''}`
  if (from && to) {
    const month = monthOf(from)
    const whole = periodOf(month)
    if (from === whole.from && to === whole.to) {
      return `en ${monthText(month)}${month === monthOf(today) ? ' (el mes en curso)' : ''}`
    }
    return from === to ? `el ${day(from)}` : `del ${day(from)} al ${day(to)}`
  }
  if (from) return `a partir del ${day(from)}`
  return to ? `hasta el ${day(to)}` : 'en todo el historial'
}

/**
 * The days asked about. It never goes past today, except this month, which is
 * taken whole: a purchase can be on a day after today (bought in Tokyo, and back).
 */
function askedPeriod(
  asked: Partial<Period>,
  today: string,
  historyStart: string | null,
): AskedPeriod {
  const from = asked.from ?? null
  if (!from && !asked.to) {
    return { from, to: null, label: periodText(null, null, today), future: false }
  }
  const thisMonth = periodOf(monthOf(today))
  const isThisMonth = from === thisMonth.from && asked.to === thisMonth.to
  const end = asked.to && (asked.to <= today || isThisMonth) ? asked.to : today
  const future = from !== null && from > today
  // One that has not come is told as it was asked.
  const to = future ? (asked.to ?? null) : end
  return {
    // Turned around (it has not come, or is before the first purchase), it finds nothing.
    query: { from: from ?? (historyStart ? periodOf(historyStart).from : end), to: end },
    from,
    to,
    label: periodText(from, to, today),
    future,
  }
}

function productData({ section, ...product }: ProductTimes): ProductOutput {
  return { ...product, section: sectionLabel(section) }
}

function times(n: number): string {
  return count(n, 'vez', 'veces')
}

/** «3 veces, la última el 20 de diciembre de 2026» */
function timesAndLast(bought: { times: number; lastBoughtOn: string }): string {
  const last = bought.times === 1 ? 'el' : 'la última el'
  return `${times(bought.times)}, ${last} ${dayLabel(bought.lastBoughtOn)}`
}

/** The model knows neither the day nor the time zone, nor since when there are purchases. */
function contextText({ today, historyStart }: HistoryOutput): string {
  const since = historyStart
    ? `el historial empieza en ${monthText(historyStart)}`
    : 'todavía no hay ninguna compra en el historial, que se llena al marcar artículos como comprados'
  return `Hoy es ${dayLabel(today)}; ${since}.`
}

/** «- Pan (Pasillos): 2 veces, la última el 22 de diciembre de 2026; cada 26 días» */
function productText(product: ProductOutput): string {
  const { name, section, everyDays } = product
  return `- ${name} (${section}): ${timesAndLast(product)}; ${everyDaysText(everyDays)}`
}

function everyDaysText(days: number | null): string {
  return days === null ? 'todavía sin promedio' : everyDaysLabel(days)
}

/** It goes from the first purchase to the last one: it does not say that it is still bought. */
const EVERY_NOTE = `Cada cuánto es el promedio entre las compras de los últimos 12 meses; hace falta haberlo comprado en ${MIN_DAYS_FOR_AVERAGE} días distintos.`

const NOT_YET = ': ese periodo todavía no ha llegado'

function moreProductsText(more: number, how: string): string[] {
  if (more === 0) return []
  const left = more === 1 ? 'Queda fuera' : 'Quedan fuera'
  return [`${left} ${count(more, 'producto', 'productos')}: ${how}`]
}

/** The most bought in a period. */
function periodAnswer(summary: PeriodSummary, asked: AskedPeriod, data: HistoryOutput): string {
  if (summary.times === 0) {
    return `No hay compras ${asked.label}${asked.future ? NOT_YET : ''}.\n${contextText(data)}`
  }
  return [
    `Lo más comprado ${asked.label}. Productos: ${summary.products.length}; veces en total: ${summary.times} (son veces que se compraron, no unidades).`,
    '',
    ...data.products.map(productText),
    ...moreProductsText(
      data.moreProducts,
      'para ver más, pide un periodo más corto o busca el producto con «search».',
    ),
    '',
    EVERY_NOTE,
    contextText(data),
  ].join('\n')
}

function everyText(days: number | null): string {
  return days === null
    ? `Cada cuánto: todavía no hay un promedio (hacen falta compras en ${MIN_DAYS_FOR_AVERAGE} días distintos de los últimos 12 meses).`
    : `Cada cuánto: ${everyDaysLabel(days)} en promedio, entre las compras de los últimos 12 meses.`
}

function purchaseText({ name, quantity, boughtOn }: PurchaseEntry): string {
  return `- ${dayLabel(boughtOn)}: ${name}${quantity ? ` · ${quantity}` : ''}`
}

/** What several names add up to, in a period or in all the history. */
interface AddedUp extends Pick<HistoryOutput, 'times' | 'products' | 'moreProducts'> {
  lastBoughtOn: string
  everyDays: number | null
}

/**
 * Several names with the same words can be the same product or not (butter and
 * peanut butter): each one goes apart, and only then all of them together. That
 * average also counts the names that were not bought in the period.
 */
function severalText(wanted: string, found: AddedUp): string[] {
  const every =
    found.everyDays === null
      ? everyDaysText(null)
      : `alguno de los que llevan ${wanted}, ${everyDaysText(found.everyDays)}`
  return [
    '',
    ...found.products.map(productText),
    ...moreProductsText(found.moreProducts, 'para verlos, busca un texto más concreto.'),
    '',
    `Todos juntos: ${timesAndLast(found)}; ${every}.`,
    EVERY_NOTE,
  ]
}

/** What was looked for, when it was bought in the period. */
function productAnswer(wanted: string, asked: AskedPeriod, data: DetailOutput): string {
  const { everyDays, lastBoughtOn, months, purchases, morePurchases } = data.detail
  const [only, ...others] = data.products
  const lines: string[] = []
  if (only && others.length === 0) {
    lines.push(
      `${wanted} ${asked.label}: ${times(data.times)} (son veces que se compró, no unidades).`,
      `Nombre en el historial: ${only.name} (${times(only.times)}).`,
      `Última vez${asked.query ? ' en ese periodo' : ''}: ${dayLabel(only.lastBoughtOn)}.`,
      everyText(everyDays),
    )
  } else if (lastBoughtOn) {
    const all = data.products.length + data.moreProducts
    lines.push(
      `${wanted} ${asked.label}: ${all} productos, cada uno aparte (son veces que se compraron, no unidades).`,
      ...severalText(wanted, { ...data, everyDays, lastBoughtOn }),
    )
  }
  // In a period of a single month it would only repeat the total.
  if (months.length > 1 || !asked.query) {
    const whose = others.length > 0 ? ', todos juntos' : ''
    const limit = asked.query ? 'los 12 últimos del periodo' : 'los últimos 12 meses'
    lines.push(
      '',
      `Veces por mes${whose} (como mucho, ${limit}):`,
      ...months.map(({ month, times: n }) => `- ${monthLabel(month)}: ${n}`),
    )
  }
  lines.push('', 'Compras, de la más reciente a la más antigua:', ...purchases.map(purchaseText))
  if (morePurchases > 0) {
    lines.push(
      `Son las ${purchases.length} más recientes de ${data.times}: para ver las demás, pide un periodo más corto con «from» y «to».`,
    )
  }
  return [...lines, '', contextText(data)].join('\n')
}

/** What was looked for, when there is nothing: not in the period, or never. */
function notBoughtAnswer(wanted: string, asked: AskedPeriod, data: DetailOutput): string {
  const { allTime, everyDays } = data.detail
  if (!allTime) {
    const hint = data.historyStart
      ? ' Si puede estar con otro nombre o en otro idioma, búscalo también así.'
      : ''
    return `No hay ninguna compra de ${wanted} en el historial.${hint}\n${contextText(data)}`
  }
  const lines = [`No hay compras de ${wanted} ${asked.label}${asked.future ? NOT_YET : ''}.`]
  const [only, ...others] = allTime.products
  if (only && others.length === 0) {
    lines.push(
      `En todo el historial sí: ${timesAndLast(allTime)} (${only.name}).`,
      everyText(everyDays),
    )
  } else {
    lines.push(
      `En todo el historial sí, ${allTime.products.length + allTime.moreProducts} productos:`,
      ...severalText(wanted, { ...allTime, everyDays }),
    )
  }
  return [...lines, contextText(data)].join('\n')
}

/** A server with the tools of one account: built for each request, it sees nothing else. */
export function createMcpServer(user: SessionUser, { lists, history, now }: ToolDeps): McpServer {
  const server = new McpServer(
    { name: 'compras', version: APP_VERSION },
    // The tools are always the same: there is no list change to listen for.
    { instructions: MCP_INSTRUCTIONS, capabilities: { tools: { listChanged: false } } },
  )

  server.registerTool(
    'list_items',
    {
      title: 'Ver la lista',
      description:
        'Lo que hay en la lista de compras, agrupado por sección en el orden de la tienda (Produce, Dairy, Carnes, Pasillos). Por defecto, solo lo pendiente (lo que falta). Lo comprado no se incluye ni se menciona, salvo que la persona pregunte por ello: entonces, «bought» para lo comprado o «all» para todo. Con «section», solo esa sección.',
      inputSchema: z.object({
        section: sectionInput.optional(),
        status: z
          .enum(['pending', 'bought', 'all'])
          .optional()
          .describe(
            'pending (por defecto): lo que falta. bought (lo comprado) y all (todo), solo si la persona pregunta por lo comprado.',
          ),
      }),
      outputSchema: z.object({ items: z.array(itemOutput) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ section, status = 'pending' }) =>
      guard('list_items', async () => {
        const only = section === undefined || section.trim() === '' ? null : findSection(section)
        if (section?.trim() && !only) return unknownSection(section)
        const { items } = await lists.snapshot(user.listId)
        const shown = only ? items.filter((item) => item.section === only) : items
        const pending =
          status === 'bought' ? [] : bySection(shown.filter((item) => item.boughtAt === null))
        const bought = status === 'pending' ? [] : shown.filter((item) => item.boughtAt !== null)
        return result(listText(pending, bought, status, only), {
          items: [...pending, ...bought].map(toOutput),
        })
      }),
  )

  server.registerTool(
    'add_items',
    {
      title: 'Añadir a la lista',
      description: `Añade uno o varios artículos (hasta ${MAX_ITEMS_PER_REQUEST}). Cada nombre, sin la cantidad («Aguacates», «Leche de almendra»); la cantidad va aparte y es texto libre («2», «1 kg», «una docena»). Deja «section» vacía: la lista elige la sección sola y aprende de las correcciones; indícala solo si la persona la pide. Lo que ya está pendiente no se repite: toma la cantidad nueva, si traes una.`,
      inputSchema: z.object({
        items: z
          .array(
            z.object({
              name: z.string().max(200).describe('El nombre, sin la cantidad: «Aguacates».'),
              quantity: z
                .string()
                .max(60)
                .optional()
                .describe('Texto libre: «2», «1 kg», «una docena».'),
              section: sectionInput
                .optional()
                .describe(`Solo si la persona la dice (${SECTION_NAMES}); si no, se elige sola.`),
            }),
          )
          .min(1)
          .max(MAX_ITEMS_PER_REQUEST),
      }),
      outputSchema: z.object({
        results: z.array(
          itemOutput
            .omit({ bought: true })
            .extend({ outcome: z.enum(['added', 'updated', 'unchanged']) }),
        ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ items }) =>
      guard('add_items', async () => {
        const entries: { name: string; quantity?: string; section?: SectionId }[] = []
        for (const input of items) {
          let section: SectionId | undefined
          if (input.section?.trim()) {
            const found = findSection(input.section)
            if (!found) return unknownSection(input.section)
            section = found
          }
          // Like the box of the app: «2 aguacates» is Aguacates · 2, and a
          // name with commas is several. With a quantity apart, the name goes as is.
          const parsed = input.quantity?.trim()
            ? [{ name: input.name, quantity: input.quantity }]
            : parseEntry(input.name)
          if (parsed.length === 0) return failure('Falta el nombre de algún artículo.')
          for (const entry of parsed) {
            entries.push({ name: entry.name, quantity: entry.quantity || undefined, section })
          }
        }
        const body = addItemsBodySchema.safeParse({ items: entries })
        if (!body.success) {
          const messages = [...new Set(body.error.issues.map((issue) => issue.message))]
          return failure(`No se añadió nada: ${messages.join(' ')}`)
        }
        const added = await lists.addItems(user.listId, body.data.items)
        if (added === 'list_full') {
          return failure(
            `La lista ya tiene ${MAX_ITEMS_PER_LIST} artículos: no se añadió nada. Quita lo comprado para hacer sitio.`,
          )
        }
        const text = added.results
          .map(
            ({ item, outcome }) =>
              `${ADDED[addedOutcome(outcome)]}: ${itemText(item)} (${sectionLabel(item.section)})`,
          )
          .join('\n')
        return result(text, {
          results: added.results.map(({ item, outcome }) => {
            const { bought: _bought, ...shown } = toOutput(item)
            return { ...shown, outcome: addedOutcome(outcome) }
          }),
        })
      }),
  )

  server.registerTool(
    'mark_bought',
    {
      title: 'Marcar como comprado',
      description:
        'Marca artículos como comprados, o los devuelve a pendientes con «bought: false». Si un nombre no está o coincide con varios, ese no se toca y la respuesta lo dice, con los candidatos. Si la persona dice que ya compró algo que no estaba en la lista, «addMissing: true» lo apunta como comprado; si no está claro que ya lo compró, pregunta antes. Si la respuesta dice que algo ya estaba comprado de otra vez y la persona lo volvió a comprar, añádelo con add_items y vuelve a marcarlo: así cuenta como otra compra.',
      inputSchema: z.object({
        items: boughtInput,
        bought: z
          .boolean()
          .optional()
          .describe('true (por defecto): comprado; false: vuelve a pendiente.'),
        addMissing: z
          .boolean()
          .optional()
          .describe(
            'true: lo que no está en la lista se añade ya comprado. Solo si la persona dice que ya lo compró. Un artículo por texto, sin comas ni aclaraciones y con la cantidad, si la dice, delante del nombre: «2 cafés», «1 kg de arroz»; «pan» y «leche» van en dos textos. Por defecto, false: lo que no está no se toca.',
          ),
      }),
      outputSchema: z.object({
        changed: z.array(z.string()),
        added: z.array(z.string()),
        unchanged: z.array(z.string()),
        ...unmatchedOutput,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ items, bought = true, addMissing = false }) =>
      guard('mark_bought', async () => {
        const marked = await lists.markByName(user.listId, items, bought, { addMissing })
        if (marked === 'list_full') {
          return failure(
            `La lista no puede pasar de ${MAX_ITEMS_PER_LIST} artículos: no se marcó ni se apuntó nada. Quita lo comprado para hacer sitio.`,
          )
        }
        const { results } = marked
        const text = byNameText(
          boughtEarlier(results, now()),
          {
            changed: bought ? 'Marcado como comprado' : 'De vuelta a pendiente',
            added: 'Apuntado como comprado (no estaba en la lista)',
            unchanged: bought ? 'Ya estaba comprado' : 'Ya estaba pendiente',
            earlier:
              'Ya estaba comprado de otra vez, hace más de 12 horas (si es otra compra, añádelo con add_items y vuelve a marcarlo)',
          },
          bought && addMissing ? notAddedText : notInListText,
        )
        return result(text, {
          changed: namesWith(results, 'changed'),
          added: namesWith(results, 'added'),
          unchanged: namesWith(results, 'unchanged'),
          ...unmatchedData(results),
        })
      }),
  )

  server.registerTool(
    'remove_items',
    {
      title: 'Quitar de la lista',
      description:
        'Quita artículos concretos de la lista. Si un nombre no está o coincide con varios, ese no se toca y la respuesta lo dice, con los candidatos. Para quitar todo lo comprado o vaciar la lista, usa clear_list.',
      inputSchema: z.object({ items: namesInput }),
      outputSchema: z.object({ removed: z.array(z.string()), ...unmatchedOutput }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ items }) =>
      guard('remove_items', async () => {
        const { results } = await lists.removeByName(user.listId, items)
        const text = byNameText(results, { removed: 'Quitado de la lista' })
        return result(text, { removed: namesWith(results, 'removed'), ...unmatchedData(results) })
      }),
  )

  server.registerTool(
    'clear_list',
    {
      title: 'Quitar lo comprado o vaciar la lista',
      description:
        '«bought» quita todo lo comprado; «all» vacía la lista entera, pendiente y comprado. Vaciarla no se puede deshacer: hazlo solo si la persona lo pide.',
      inputSchema: z.object({
        scope: z
          .enum(['bought', 'all'])
          .describe('bought: quita lo comprado; all: vacía la lista entera.'),
      }),
      outputSchema: z.object({ removed: z.number().int() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ scope }) =>
      guard('clear_list', async () => {
        const { removed } = await lists.clear(user.listId, scope)
        const items = count(removed, 'artículo', 'artículos')
        const text =
          scope === 'bought'
            ? removed > 0
              ? `Quitado lo comprado: ${items}.`
              : 'No había nada comprado.'
            : removed > 0
              ? `Lista vaciada: se quitaron ${items}.`
              : 'La lista ya estaba vacía.'
        return result(text, { removed })
      }),
  )

  server.registerTool(
    'purchase_history',
    {
      title: 'Ver el historial de compras',
      description:
        'Lo que la persona ha comprado y cuándo, aunque ya no esté en la lista. Úsala solo si pregunta por ello: cuánto o cuántas veces compró algo, cuándo fue la última vez, cada cuánto o qué compra más. Sin «search», lo más comprado del periodo (por defecto, este mes); con «search», el detalle de un producto (por defecto, en todo el historial). Cuenta veces, no unidades. Con «search» salen todos los nombres que llevan esas palabras («leche» trae también «Leche de almendra»), cada uno aparte y luego todos juntos: responde solo con los que son lo que pregunta y di cuáles. Para lo que hay ahora en la lista, usa list_items.',
      inputSchema: z.object({
        search: z
          .array(z.string().max(200))
          .min(1)
          .max(MAX_SEARCH_TEXTS)
          .optional()
          .describe(
            'Un solo producto, sin importar mayúsculas, acentos ni plurales. Varios textos solo para juntar sinónimos o idiomas: ["café", "coffee"].',
          ),
        month: monthSchema
          .optional()
          .describe('Un mes entero: AAAA-MM. No se combina con «from» ni «to».'),
        from: daySchema
          .optional()
          .describe('Primer día, incluido: AAAA-MM-DD. Sin «to», hasta hoy.'),
        to: daySchema
          .optional()
          .describe('Último día, incluido: AAAA-MM-DD. Sin «from», desde la primera compra.'),
      }),
      outputSchema: historyOutput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ search, month, from, to }) =>
      guard('purchase_history', async () => {
        if (month && (from || to)) {
          return failure('Usa «month», o bien «from» y «to», pero no todo a la vez.')
        }
        if (from && to && from > to) {
          return failure(`«from» (${from}) no puede ir después de «to» (${to}).`)
        }
        // A text without letters or digits names nothing.
        const texts = search && [...new Set(search.map(collapse).filter((text) => itemKey(text)))]
        if (texts?.length === 0) return failure('Falta qué buscar: escribe el nombre del producto.')

        const today = await history.today(user.listId)
        const historyStart = await history.firstMonth(user.listId)
        const wholeMonth = month ?? (texts || from || to ? undefined : monthOf(today))
        const asked = askedPeriod(
          wholeMonth ? periodOf(wholeMonth) : { from, to },
          today,
          historyStart,
        )
        const base = { today, from: asked.from, to: asked.to, historyStart }
        const shown = ({ times, products }: Pick<PeriodSummary, 'times' | 'products'>) => ({
          times,
          products: products.slice(0, MAX_PRODUCTS).map(productData),
          moreProducts: Math.max(0, products.length - MAX_PRODUCTS),
        })

        if (!texts) {
          const summary = await history.period(user.listId, asked.query ?? periodOf(monthOf(today)))
          const data = { ...base, ...shown(summary) }
          return result(periodAnswer(summary, asked, data), data)
        }

        const found = await history.product(
          user.listId,
          { search: texts },
          { period: asked.query, limit: MAX_PURCHASES },
        )
        // Not bought in the period is not the same as never bought.
        const ever =
          found.times === 0 && asked.query
            ? await history.product(user.listId, { search: texts }, { limit: 1 })
            : null
        const [only, ...others] = found.products
        const data: DetailOutput = {
          ...base,
          ...shown(found),
          detail: {
            // The one of `found` also counts the names that were not bought in
            // the period: with only one that was, the average is of that one.
            everyDays: only && others.length === 0 ? only.everyDays : found.everyDays,
            lastBoughtOn: found.lastBoughtOn,
            // Before the first purchase nothing was kept: a 0 there would be made up.
            months: found.months.filter((m) => historyStart !== null && m.month >= historyStart),
            purchases: found.purchases,
            morePurchases: found.times - found.purchases.length,
            allTime: ever?.lastBoughtOn
              ? { ...shown(ever), lastBoughtOn: ever.lastBoughtOn }
              : undefined,
          },
        }
        const wanted = texts.map((text) => `«${text}»`).join(' o ')
        return result(
          found.times === 0
            ? notBoughtAnswer(wanted, asked, data)
            : productAnswer(wanted, asked, data),
          data,
        )
      }),
  )

  return server
}
