import { type CSSProperties, type MouseEvent, memo } from 'react'
import type { Item } from '../../shared/item'
import type { SectionId } from '../../shared/sections'
import { MoreIcon } from '../ui/icons'
import styles from './List.module.css'

/** The section's color, for the dot and the circle (never alone: the name is always there). */
export function sectionColor(section: SectionId): CSSProperties {
  return { '--c': `var(--${section})` } as CSSProperties
}

interface ItemRowProps {
  item: Item
  flash: boolean
  /** `viaKeyboard`: the row will leave its place, so the focus has to go somewhere. */
  onToggle: (item: Item, viaKeyboard: boolean) => void
  onEdit: (item: Item) => void
}

/** A row: tapping it marks or unmarks; ⋯ opens its sheet. */
export const ItemRow = memo(function ItemRow({ item, flash, onToggle, onEdit }: ItemRowProps) {
  const bought = item.boughtAt !== null
  const classes = [styles.row, bought ? styles.bought : null, flash ? styles.flash : null]
  return (
    <li
      className={classes.filter(Boolean).join(' ')}
      style={sectionColor(item.section)}
      data-item-id={item.id}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: the whole row is the target, with the name and the quantity inside */}
      <button
        type="button"
        role="checkbox"
        aria-checked={bought}
        // The spans would run together («Aguacates2»): the name says it whole.
        aria-label={item.quantity ? `${item.name}, ${item.quantity}` : item.name}
        className={styles.toggle}
        // A click from the keyboard has no pointer detail.
        onClick={(event: MouseEvent) => onToggle(item, event.detail === 0)}
      >
        <span className={styles.check} aria-hidden="true" />
        <span className={styles.name}>{item.name}</span>
        <span className={styles.quantity}>{item.quantity}</span>
      </button>
      <button
        type="button"
        className={styles.more}
        aria-label={`Editar ${item.name}`}
        onClick={() => onEdit(item)}
      >
        <MoreIcon />
      </button>
    </li>
  )
})
