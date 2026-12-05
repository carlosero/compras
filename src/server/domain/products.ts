import { MAX_PRODUCTS_PER_LIST, type Product } from '../../shared/products'
import type { SectionId } from '../../shared/sections'
import { itemKey } from '../../shared/text'
import type { Sql } from '../sql'

interface ProductRow {
  name: string
  section: SectionId
  times_added: number
  last_added_at: Date | string
}

/** A name and the section it is in. */
interface Placed {
  name: string
  section: SectionId
}

/**
 * What a list learned of the names it has had. The list's changes call it
 * inside their own transaction (`new Products(tx)`), so what it learns goes
 * with the change that taught it.
 */
export class Products {
  constructor(private readonly sql: Sql) {}

  /** Everything learned, the last one added first. */
  async list(listId: string): Promise<Product[]> {
    const rows = await this.sql.query<ProductRow>(
      `SELECT name, section, times_added, last_added_at FROM products
       WHERE list_id = $1 ORDER BY last_added_at DESC, name_key`,
      [listId],
    )
    return rows.map((row) => ({
      name: row.name,
      section: row.section,
      timesAdded: Number(row.times_added),
      lastAddedAt: new Date(row.last_added_at).toISOString(),
    }))
  }

  /** The learned section of each of these keys that has one, for classify. */
  async sections(listId: string, keys: string[]): Promise<Map<string, SectionId>> {
    if (keys.length === 0) return new Map()
    const rows = await this.sql.query<{ name_key: string; section: SectionId }>(
      'SELECT name_key, section FROM products WHERE list_id = $1 AND name_key = ANY($2::text[])',
      [listId, keys],
    )
    return new Map(rows.map((row) => [row.name_key, row.section]))
  }

  /** Added to the list (or back to pending): one time more, in its section unless corrected by hand. */
  async added(listId: string, item: Placed, at: string): Promise<void> {
    await this.sql.query(
      `INSERT INTO products AS p
         (list_id, name_key, name, section, section_source, times_added, last_added_at)
       VALUES ($1, $2, $3, $4, 'auto', 1, $5)
       ON CONFLICT (list_id, name_key) DO UPDATE SET
         name = EXCLUDED.name,
         section = CASE WHEN p.section_source = 'user' THEN p.section ELSE EXCLUDED.section END,
         times_added = p.times_added + 1,
         last_added_at = EXCLUDED.last_added_at`,
      [listId, itemKey(item.name), item.name, item.section, at],
    )
  }

  /** Moved to another section by hand: from now on, the name goes there. */
  async corrected(listId: string, item: Placed, at: string): Promise<void> {
    await this.sql.query(
      `INSERT INTO products AS p
         (list_id, name_key, name, section, section_source, times_added, last_added_at)
       VALUES ($1, $2, $3, $4, 'user', 1, $5)
       ON CONFLICT (list_id, name_key) DO UPDATE SET
         name = EXCLUDED.name, section = EXCLUDED.section, section_source = 'user'`,
      [listId, itemKey(item.name), item.name, item.section, at],
    )
  }

  /** Past the limit, forgets the automatic ones added longest ago (and only then the rest). */
  async trim(listId: string): Promise<void> {
    const [stats] = await this.sql.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM products WHERE list_id = $1',
      [listId],
    )
    if (Number(stats?.n ?? 0) <= MAX_PRODUCTS_PER_LIST) return
    await this.sql.query(
      `DELETE FROM products WHERE list_id = $1 AND name_key IN (
         SELECT name_key FROM products WHERE list_id = $1
         ORDER BY section_source = 'user' DESC, last_added_at DESC, name_key
         OFFSET $2
       )`,
      [listId, MAX_PRODUCTS_PER_LIST],
    )
  }
}
