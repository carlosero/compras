import { type FormEvent, useId, useState } from 'react'
import { ITEM_NAME_MAX, ITEM_QUANTITY_MAX, type Item, type ItemPatch } from '../../shared/item'
import { SECTIONS, type SectionId, sectionLabel } from '../../shared/sections'
import { cleanName, collapse, itemKey } from '../../shared/text'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { TextField } from '../ui/TextField'
import { sectionColor } from './ItemRow'
import styles from './List.module.css'

export type SaveResult = 'ok' | 'name_taken' | 'not_found'

interface ItemSheetProps {
  /** The item being edited, or null while the sheet is closed. */
  item: Item | null
  onClose: () => void
  /** Saves the changes; says when the new name is already in the list. */
  onSave: (item: Item, patch: ItemPatch) => SaveResult
  onDelete: (item: Item) => void
}

/**
 * The item's sheet: name, quantity, section and «Borrar». A bottom sheet on
 * phones, a centered dialog on wider screens. The dialog stays mounted so that
 * closing it gives the focus back to the «⋯» that opened it.
 */
export function ItemSheet({ item, onClose, onSave, onDelete }: ItemSheetProps) {
  const formId = useId()
  return (
    <Dialog
      open={item !== null}
      sheet
      hideTitle
      initialFocus="dialog"
      title={item ? `Editar ${item.name}` : 'Editar'}
      onClose={onClose}
      footer={
        item ? (
          <>
            <Button variant="ghost" className={styles.deleteButton} onClick={() => onDelete(item)}>
              Borrar
            </Button>
            <Button variant="primary" type="submit" form={formId}>
              Listo
            </Button>
          </>
        ) : null
      }
    >
      {/* Without a key: the item can change its id meanwhile, and what was typed stays. */}
      {item ? <ItemForm id={formId} item={item} onSave={onSave} onDone={onClose} /> : null}
    </Dialog>
  )
}

interface ItemFormProps {
  id: string
  item: Item
  onSave: (item: Item, patch: ItemPatch) => SaveResult
  onDone: () => void
}

function ItemForm({ id, item, onSave, onDone }: ItemFormProps) {
  // As it was on opening: what changes elsewhere meanwhile is not an edit made here.
  const [opened] = useState(item)
  const [name, setName] = useState(opened.name)
  const [quantity, setQuantity] = useState(opened.quantity)
  const [section, setSection] = useState<SectionId>(opened.section)
  const [error, setError] = useState<string | null>(null)
  // Moving it teaches the list: say so while choosing.
  const shownName = itemKey(name) ? cleanName(name) : opened.name
  const hint =
    section === opened.section
      ? ''
      : `La próxima vez, «${shownName}» irá directo a ${sectionLabel(section)}.`

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const newName = cleanName(name)
    if (!itemKey(newName)) {
      setError('Escribe un nombre.')
      return
    }
    const patch: ItemPatch = {}
    if (newName !== opened.name) patch.name = newName
    const newQuantity = collapse(quantity)
    if (newQuantity !== opened.quantity) patch.quantity = newQuantity
    if (section !== opened.section) patch.section = section
    if (Object.keys(patch).length > 0 && onSave(item, patch) === 'name_taken') {
      setError(`Ya hay «${newName}» en la lista.`)
      return
    }
    onDone()
  }

  return (
    <form id={id} className={styles.sheetForm} onSubmit={save} noValidate>
      <TextField
        label="Nombre"
        value={name}
        maxLength={ITEM_NAME_MAX}
        onChange={(event) => {
          setName(event.target.value)
          setError(null)
        }}
        error={error}
        autoCapitalize="sentences"
        autoComplete="off"
        enterKeyHint="done"
      />
      <TextField
        label="Cantidad"
        value={quantity}
        maxLength={ITEM_QUANTITY_MAX}
        onChange={(event) => setQuantity(event.target.value)}
        placeholder="2, 1 galón, 500 g…"
        autoComplete="off"
        enterKeyHint="done"
      />
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>Sección</legend>
        <div className={styles.segmented}>
          {SECTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={styles.segment}
              style={sectionColor(option.id)}
              aria-pressed={option.id === section}
              onClick={() => setSection(option.id)}
            >
              <span className={styles.dot} aria-hidden="true" />
              {option.label}
            </button>
          ))}
        </div>
        <p className={styles.hint} aria-live="polite">
          {hint}
        </p>
      </fieldset>
    </form>
  )
}
