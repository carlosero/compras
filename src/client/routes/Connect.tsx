import { useCallback, useEffect, useState } from 'react'
import { useLocation } from 'wouter'
import { ApiError, oauthApi } from '../api'
import { useSession } from '../session'
import { Button } from '../ui/Button'
import { FullPageMessage } from '../ui/FullPageMessage'
import { Logo } from '../ui/Logo'
import { useDocumentTitle } from '../useDocumentTitle'
import { useRawSearch } from '../useRawSearch'
import styles from './Connect.module.css'

/** What a connected app can do: everything the MCP tools do. */
const PERMISSIONS = [
  'Ver lo que falta y lo comprado',
  'Ver el historial de lo que has comprado',
  'Añadir artículos',
  'Marcarlos como comprados',
  'Quitar artículos y vaciar la lista',
]

type Client =
  | { state: 'loading' }
  /** `host`: where the browser goes back to, as the server read the registered redirect_uri. */
  | { state: 'ready'; name: string; host: string }
  /** No client_id, or the server does not know it: nothing to retry here. */
  | { state: 'invalid' }
  /** No connection or a server error: worth another try. */
  | { state: 'failed' }

/** «Conectar»: an app (Claude) asks for the list; «Permitir» or «Cancelar». */
export function Connect() {
  useDocumentTitle('Conectar')
  // Raw: it goes back to the server exactly as it arrived.
  const query = useRawSearch()
  const [, navigate] = useLocation()
  const email = useSession((state) => state.user?.email)
  const params = new URLSearchParams(query)
  const clientId = params.get('client_id')
  const redirectUri = params.get('redirect_uri')
  const [client, setClient] = useState<Client>({ state: 'loading' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (active: () => boolean = () => true) => {
      if (!clientId || !redirectUri) {
        setClient({ state: 'invalid' })
        return
      }
      setClient({ state: 'loading' })
      try {
        const { clientName, redirectHost } = await oauthApi.client(clientId, redirectUri)
        if (active()) setClient({ state: 'ready', name: clientName, host: redirectHost })
      } catch (failure) {
        if (!active()) return
        const invalid =
          failure instanceof ApiError && (failure.status === 400 || failure.status === 404)
        setClient({ state: invalid ? 'invalid' : 'failed' })
      }
    },
    [clientId, redirectUri],
  )

  useEffect(() => {
    let active = true
    void load(() => active)
    return () => {
      active = false
    }
  }, [load])

  async function decide(approve: boolean) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const { redirectTo } = await oauthApi.authorize({ approve, query })
      // Stays busy: the browser is leaving for the app.
      window.location.assign(redirectTo)
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? failure.message
          : 'No se pudo completar. Vuelve a intentarlo.',
      )
      setBusy(false)
    }
  }

  if (client.state === 'loading') return <FullPageMessage busy />
  if (client.state === 'invalid') {
    return (
      <FullPageMessage
        title="Esta petición no es válida"
        actions={
          <Button variant="primary" onClick={() => navigate('/')}>
            Ir a la lista
          </Button>
        }
      >
        Vuelve a Claude e inténtalo de nuevo desde allí.
      </FullPageMessage>
    )
  }
  if (client.state === 'failed') {
    return (
      <FullPageMessage
        title="No se pudo cargar"
        actions={
          <Button variant="primary" onClick={() => void load()}>
            Reintentar
          </Button>
        }
      >
        No se pudo hablar con el servidor.
      </FullPageMessage>
    )
  }

  // The name is the client's own word (registration is open); the host is
  // where the code really goes, so it is shown plainly.
  const { name, host } = client
  return (
    <main className={styles.page}>
      <div className={styles.column}>
        <div className={styles.pair} aria-hidden="true">
          <Logo size={64} />
          <span className={styles.dots}>··· ⇄ ···</span>
          <span className={styles.client}>{name.trim().charAt(0).toUpperCase() || '?'}</span>
        </div>
        <h1 className={styles.title}>«{name}» quiere usar tu lista de compras</h1>
        <ul className={styles.permissions} aria-label="Lo que podrá hacer">
          {PERMISSIONS.map((permission) => (
            <li key={permission}>{permission}</li>
          ))}
        </ul>
        <p className={styles.destination}>
          Al permitir, volverás a <strong className={styles.host}>{host}</strong>.
        </p>
        <p className={styles.small}>
          Entraste como {email}. Puedes desconectarla cuando quieras en Ajustes.
        </p>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.stack}>
          <Button variant="primary" block disabled={busy} onClick={() => void decide(true)}>
            Permitir
          </Button>
          <Button block disabled={busy} onClick={() => void decide(false)}>
            Cancelar
          </Button>
        </div>
      </div>
    </main>
  )
}
