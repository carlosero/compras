import { type FormEvent, type Ref, useState } from 'react'
import { PlusIcon } from '../ui/icons'
import styles from './List.module.css'

interface AddFormProps {
  onAdd: (text: string) => void
  inputRef?: Ref<HTMLInputElement>
}

/** «Añadir…»: Intro adds; several at once, separated by commas. */
export function AddForm({ onAdd, inputRef }: AddFormProps) {
  const [text, setText] = useState('')

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!text.trim()) return
    onAdd(text)
    setText('')
  }

  return (
    <form className={styles.add} onSubmit={submit} autoComplete="off">
      <input
        ref={inputRef}
        className={styles.addInput}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Añadir… (leche, 2 aguacates)"
        aria-label="Añadir a la lista"
        autoCapitalize="sentences"
      />
      <button type="submit" className={styles.addButton} aria-label="Añadir">
        <PlusIcon />
      </button>
    </form>
  )
}
