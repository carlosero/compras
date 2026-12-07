import { type FormEvent, useCallback, useEffect, useId, useState } from 'react'
import type { CreatedTokenResponse, PersonalTokenInfo } from '../../shared/tokens'
import { TOKEN_NAME_MAX } from '../../shared/tokens'
import { ApiError, tokensApi } from '../api'
import styles from '../routes/Settings.module.css'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { TextField } from '../ui/TextField'
import { showToast } from '../ui/toast'
import { copy, mcpAddress } from './copy'
import { createdOn, usedAgo } from './when'

function message(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback
}

/** The command that adds the MCP to Claude Code with a token. */
function claudeCodeCommand(token: string): string {
  return `claude mcp add --transport http compras ${mcpAddress()} --header "x-api-key: ${token}"`
}

interface CreateTokenProps {
  onCreated: (token: PersonalTokenInfo) => void
  onClose: () => void
}

/** «Crear token»: a name, and then the token, shown this once with the command. */
function CreateToken({ onCreated, onClose }: CreateTokenProps) {
  const formId = useId()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<CreatedTokenResponse | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (!name.trim()) {
      setError('Ponle un nombre: dónde lo vas a usar.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const token = await tokensApi.create(name)
      const { token: _secret, ...info } = token
      onCreated(info)
      setCreated(token)
    } catch (failure) {
      setError(message(failure, 'No se pudo crear el token. Vuelve a intentarlo.'))
    } finally {
      setBusy(false)
    }
  }

  if (created) {
    const command = claudeCodeCommand(created.token)
    return (
      <Dialog
        open
        title="Tu token"
        description="Cópialo ahora: es la única vez que se muestra."
        onClose={onClose}
        initialFocus="dialog"
        footer={
          <Button variant="primary" onClick={onClose}>
            Listo
          </Button>
        }
      >
        <div className={styles.secretBlock}>
          <code className={styles.secret}>{created.token}</code>
          <Button size="sm" onClick={() => void copy(created.token, 'Token copiado')}>
            Copiar token
          </Button>
        </div>
        <div className={styles.secretBlock}>
          <p className={styles.text}>Para Claude Code, en una terminal:</p>
          <code className={styles.secret}>{command}</code>
          <Button size="sm" onClick={() => void copy(command, 'Comando copiado')}>
            Copiar comando
          </Button>
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog
      open
      title="Crear un token"
      // While it is being created, closing would lose the only sight of it.
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>
            Crear
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <TextField
          label="Nombre"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={TOKEN_NAME_MAX}
          autoComplete="off"
          hint="Dónde lo vas a usar, por ejemplo: Claude Code (portátil)."
          error={error}
        />
      </form>
    </Dialog>
  )
}

/** «Tokens personales»: for the tools that let you set a header, such as Claude Code. */
export function PersonalTokens() {
  const [tokens, setTokens] = useState<PersonalTokenInfo[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<PersonalTokenInfo | null>(null)

  const load = useCallback(async (active: () => boolean = () => true) => {
    setFailed(false)
    try {
      const { tokens } = await tokensApi.list()
      if (active()) setTokens(tokens)
    } catch {
      if (active()) setFailed(true)
    }
  }, [])

  useEffect(() => {
    let active = true
    void load(() => active)
    return () => {
      active = false
    }
  }, [load])

  async function revoke(token: PersonalTokenInfo) {
    setRevoking(null)
    try {
      await tokensApi.revoke(token.id)
    } catch (failure) {
      // Already gone (revoked somewhere else): the list only catches up.
      if (!(failure instanceof ApiError && failure.status === 404)) {
        showToast(message(failure, 'No se pudo revocar el token. Vuelve a intentarlo.'))
        return
      }
    }
    setTokens((current) => current?.filter((other) => other.id !== token.id) ?? null)
    showToast('Token revocado')
  }

  return (
    <section className={styles.group} aria-labelledby="ajustes-tokens">
      <h2 id="ajustes-tokens" className={styles.groupTitle}>
        Tokens personales
      </h2>
      <div className={styles.card}>
        {tokens === null && !failed ? (
          <div className={styles.line} role="status">
            <span className={styles.text}>Cargando…</span>
          </div>
        ) : null}
        {failed ? (
          <div className={styles.line}>
            <span className={styles.grow} role="alert">
              No se pudieron cargar los tokens.
            </span>
            <button type="button" className={styles.action} onClick={() => void load()}>
              Reintentar
            </button>
          </div>
        ) : null}
        {tokens && tokens.length > 0 ? (
          <ul className={styles.rows} aria-label="Tus tokens">
            {tokens.map((token) => (
              <li key={token.id} className={styles.line}>
                <div className={styles.who}>
                  <span className={styles.name}>{token.name}</span>
                  <span className={styles.small}>
                    {createdOn(token.createdAt)} · {usedAgo(token.lastUsedAt)}
                  </span>
                </div>
                <button
                  type="button"
                  className={`${styles.action} ${styles.danger}`}
                  aria-label={`Revocar ${token.name}`}
                  onClick={() => setRevoking(token)}
                >
                  Revocar
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {tokens ? (
          <div className={`${styles.line} ${styles.divided}`}>
            <button type="button" className={styles.action} onClick={() => setCreating(true)}>
              <span aria-hidden="true">+ </span>Crear token
            </button>
          </div>
        ) : null}
      </div>
      <p className={styles.foot}>
        Para herramientas que dejan poner una cabecera, como Claude Code:{' '}
        <code className={styles.code}>x-api-key: cpat_…</code>. El token se muestra una sola vez.
      </p>

      {creating ? (
        <CreateToken
          onCreated={(token) => setTokens((current) => [token, ...(current ?? [])])}
          onClose={() => setCreating(false)}
        />
      ) : null}

      <Dialog
        open={revoking !== null}
        role="alertdialog"
        title={revoking ? `¿Revocar «${revoking.name}»?` : 'Revocar'}
        description="Lo que lo use dejará de poder entrar en tu lista. No se puede deshacer."
        onClose={() => setRevoking(null)}
        footer={
          <>
            <Button onClick={() => setRevoking(null)}>Cancelar</Button>
            <Button variant="danger" onClick={() => revoking && void revoke(revoking)}>
              Revocar
            </Button>
          </>
        }
      />
    </section>
  )
}
