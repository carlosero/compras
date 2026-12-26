import { type FormEvent, useId, useRef, useState } from 'react'
import { ITEM_NAME_MAX } from '../../shared/item'
import { collapse, itemKey } from '../../shared/text'
import listStyles from '../list/List.module.css'
import styles from '../routes/History.module.css'
import { SearchIcon } from '../ui/icons'

interface SearchFormProps {
  /** What is being searched now. */
  initial: string
  onSearch: (text: string) => void
}

/** Any product by a word of its name. */
export function SearchForm({ initial, onSearch }: SearchFormProps) {
  const [text, setText] = useState(initial)
  const [empty, setEmpty] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const errorId = useId()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // The same rule as the server: without letters or digits there is nothing to look for.
    if (itemKey(text)) {
      onSearch(collapse(text))
    } else {
      setEmpty(true)
      field.current?.focus()
    }
  }

  return (
    <form className={styles.search} onSubmit={submit} autoComplete="off">
      <input
        ref={field}
        className={listStyles.addInput}
        value={text}
        maxLength={ITEM_NAME_MAX}
        onChange={(event) => {
          setText(event.target.value)
          setEmpty(false)
        }}
        placeholder="Buscar un producto"
        aria-label="Buscar un producto"
        aria-invalid={empty || undefined}
        aria-describedby={empty ? errorId : undefined}
        enterKeyHint="search"
      />
      <button type="submit" className={listStyles.addButton} aria-label="Buscar">
        <SearchIcon />
      </button>
      {empty ? (
        <p id={errorId} className={styles.searchError} role="alert">
          Escribe alguna letra o número.
        </p>
      ) : null}
    </form>
  )
}
