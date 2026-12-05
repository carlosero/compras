export const SECTION_IDS = ['produce', 'dairy', 'meat', 'aisles'] as const

export type SectionId = (typeof SECTION_IDS)[number]

export interface Section {
  id: SectionId
  label: string
}

/** In the order of the store. */
export const SECTIONS: readonly Section[] = [
  { id: 'produce', label: 'Produce' },
  { id: 'dairy', label: 'Dairy' },
  { id: 'meat', label: 'Carnes' },
  { id: 'aisles', label: 'Pasillos' },
]

/** Where whatever the list does not recognize goes. */
export const DEFAULT_SECTION: SectionId = 'aisles'

export function isSectionId(value: unknown): value is SectionId {
  return typeof value === 'string' && (SECTION_IDS as readonly string[]).includes(value)
}

export function sectionLabel(id: SectionId): string {
  return SECTIONS.find((section) => section.id === id)?.label ?? id
}
