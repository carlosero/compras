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
import { SECTIONS, type SectionId, sectionLabel } from '../../shared/sections'
import { parseEntry } from '../../shared/text'
import { APP_VERSION } from '../../shared/version'
import { z } from '../../shared/zod'
import type { SessionUser } from '../domain/accounts'
import type { ByName, Lists } from '../domain/list'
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
  '«¿Qué me falta?» es list_items (por defecto, lo pendiente). No consultes ni menciones lo comprado si la persona no pregunta por ello. Vaciar la lista entera no se puede deshacer: hazlo solo si la persona lo pide.',
].join('\n')

export interface ToolDeps {
  lists: Lists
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

/** The lines for what was not found or was ambiguous, after the ones that worked. */
function byNameText<Outcome extends string>(
  results: ByName<Outcome>[],
  headings: Record<Outcome, string>,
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
  if (missing.length > 0) lines.push(`No está en la lista: ${missing.join(', ')}`)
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

/** A server with the tools of one account: built for each request, it sees nothing else. */
export function createMcpServer(user: SessionUser, { lists }: ToolDeps): McpServer {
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
        'Marca artículos como comprados, o los devuelve a pendientes con «bought: false». Si un nombre no está o coincide con varios, ese no se toca y la respuesta lo dice, con los candidatos.',
      inputSchema: z.object({
        items: namesInput,
        bought: z
          .boolean()
          .optional()
          .describe('true (por defecto): comprado; false: vuelve a pendiente.'),
      }),
      outputSchema: z.object({
        changed: z.array(z.string()),
        unchanged: z.array(z.string()),
        ...unmatchedOutput,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ items, bought = true }) =>
      guard('mark_bought', async () => {
        const { results } = await lists.markByName(user.listId, items, bought)
        const text = byNameText(results, {
          changed: bought ? 'Marcado como comprado' : 'De vuelta a pendiente',
          unchanged: bought ? 'Ya estaba comprado' : 'Ya estaba pendiente',
        })
        return result(text, {
          changed: namesWith(results, 'changed'),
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

  return server
}
