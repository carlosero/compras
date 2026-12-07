import {
  type FormEvent,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react'
import type { Item } from '../../shared/item'
import type { Product } from '../../shared/products'
import { sectionLabel } from '../../shared/sections'
import type { ParsedEntry } from '../../shared/text'
import { PlusIcon } from '../ui/icons'
import { sectionColor } from './ItemRow'
import styles from './List.module.css'
import { type Suggestion, type Suggestions, suggest } from './suggest'

interface AddFormProps {
  /** Adds what was typed, or the suggestion chosen (already read). */
  onAdd: (input: string | ParsedEntry[]) => void
  /** What the list has had: the suggestions come from here. */
  products: readonly Product[]
  /** What is in the list now, to say what is already there. */
  items: readonly Item[]
  inputRef?: Ref<HTMLInputElement>
}

const CLOSED: Suggestions = { quantity: '', options: [] }

/**
 * «Añadir…»: Intro adds; several at once, separated by commas. While typing,
 * it suggests what the list has had before (a combobox: the arrows choose,
 * Intro adds the one chosen, Esc closes; on a phone, a tap).
 */
export function AddForm({ onAdd, products, items, inputRef }: AddFormProps) {
  const [text, setText] = useState('')
  const [focused, setFocused] = useState(false)
  // Esc closes the suggestions until the text changes.
  const [dismissed, setDismissed] = useState(false)
  const [active, setActive] = useState(-1)
  const listboxId = useId()
  const optionId = (index: number) => `${listboxId}-${index}`

  const { quantity, options } = useMemo(
    () => (focused && !dismissed ? suggest(text, products, items) : CLOSED),
    [focused, dismissed, text, products, items],
  )
  const open = options.length > 0
  const chosen: Suggestion | undefined = open && active >= 0 ? options[active] : undefined

  // The one chosen with the arrows stays in sight.
  useEffect(() => {
    if (active >= 0)
      document.getElementById(`${listboxId}-${active}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, listboxId])

  function clear() {
    setText('')
    setActive(-1)
    setDismissed(false)
  }

  function choose(option: Suggestion) {
    onAdd([{ name: option.name, quantity }])
    clear()
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (chosen) {
      choose(chosen)
      return
    }
    if (!text.trim()) return
    onAdd(text)
    clear()
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const down = event.key === 'ArrowDown'
    if (down || event.key === 'ArrowUp') {
      if (!open) {
        // Closed with Esc: the arrow down opens them again.
        if (down && dismissed) {
          event.preventDefault()
          setDismissed(false)
          setActive(0)
        }
        return
      }
      event.preventDefault()
      const count = options.length
      setActive((current) =>
        down ? (current + 1) % count : current <= 0 ? count - 1 : current - 1,
      )
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      setDismissed(true)
      setActive(-1)
    }
  }

  return (
    <form className={styles.add} onSubmit={submit} autoComplete="off">
      <input
        ref={inputRef}
        className={styles.addInput}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setActive(-1)
          setDismissed(false)
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          setActive(-1)
        }}
        onKeyDown={onKeyDown}
        placeholder="Añadir… (leche, 2 aguacates)"
        aria-label="Añadir a la lista"
        autoCapitalize="sentences"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={chosen ? optionId(active) : undefined}
      />
      <button type="submit" className={styles.addButton} aria-label="Añadir">
        <PlusIcon />
      </button>
      <div
        id={listboxId}
        role="listbox"
        aria-label="Sugerencias"
        className={styles.suggest}
        hidden={!open}
        // A press on a suggestion must not take the focus from the field.
        onMouseDown={(event) => event.preventDefault()}
      >
        {options.map((option, index) => (
          // The keyboard stays in the field (aria-activedescendant); a tap or a click chooses.
          // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox field handles the keys
          <div
            key={option.name}
            id={optionId(index)}
            role="option"
            tabIndex={-1}
            aria-selected={index === active}
            aria-label={`${option.name}, ${option.onList ? 'en la lista' : sectionLabel(option.section)}`}
            className={styles.option}
            style={sectionColor(option.section)}
            onClick={() => choose(option)}
          >
            <span className={styles.dot} aria-hidden="true" />
            <span className={styles.optionName}>{option.name}</span>
            {/* What it reads is in its name, word for word (WCAG 2.5.3). */}{' '}
            <span className={option.onList ? styles.onList : styles.optionSection}>
              {option.onList ? 'en la lista' : sectionLabel(option.section)}
            </span>
          </div>
        ))}
      </div>
    </form>
  )
}
