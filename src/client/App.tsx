import { useEffect } from 'react'
import { Redirect, Route, Switch, useLocation } from 'wouter'
import { setUnauthorizedHandler } from './api'
import { useList } from './list/store'
import { Connect } from './routes/Connect'
import { History } from './routes/History'
import { List } from './routes/List'
import { Login } from './routes/Login'
import { LoginForm } from './routes/LoginForm'
import { Register } from './routes/Register'
import { Settings } from './routes/Settings'
import { safeReturnPath, useSession } from './session'
import { Button } from './ui/Button'
import { Dialog } from './ui/Dialog'
import { FullPageMessage } from './ui/FullPageMessage'
import { Toaster } from './ui/Toaster'
import { dismissToast } from './ui/toast'
import { useRawSearch } from './useRawSearch'

export function App() {
  const status = useSession((s) => s.status)
  const email = useSession((s) => s.user?.email)
  const check = useSession((s) => s.check)
  const logout = useSession((s) => s.logout)

  useEffect(() => {
    void check()
  }, [check])

  useEffect(() => {
    setUnauthorizedHandler(() => useSession.getState().expire())
    return () => setUnauthorizedHandler(null)
  }, [])

  // The list follows the session: forgotten on leaving, resumed on coming back.
  useEffect(
    () =>
      useSession.subscribe((state, previous) => {
        if (state.status === previous.status) return
        if (state.status === 'anonymous') {
          useList.getState().reset()
          dismissToast()
        } else if (state.status === 'authenticated' && previous.status === 'expired') {
          useList.getState().resume()
        }
      }),
    [],
  )

  if (status === 'loading') return <FullPageMessage busy />
  if (status === 'offline') {
    return (
      <FullPageMessage
        title="Sin conexión"
        actions={<Button onClick={() => void check()}>Reintentar</Button>}
      >
        No se pudo hablar con el servidor.
      </FullPageMessage>
    )
  }

  const authenticated = status === 'authenticated'
  // When the session ends while using the app, the page stays mounted (same
  // tree, so nothing pending is lost) and a dialog asks to log in again.
  const expired = status === 'expired'
  return (
    <>
      <Switch>
        <Route path="/entrar">{authenticated ? <BackFromLogin /> : <Login />}</Route>
        <Route path="/registro">{authenticated ? <BackFromLogin /> : <Register />}</Route>
        <Route>{authenticated || expired ? <PrivateRoutes /> : <ToLogin />}</Route>
      </Switch>
      <Dialog
        open={expired}
        onClose={() => {}}
        title="Tu sesión terminó"
        description="Vuelve a entrar para seguir. Lo que tengas pendiente se envía al entrar."
        footer={
          <Button variant="link" onClick={() => void logout()}>
            Entrar con otra cuenta
          </Button>
        }
      >
        <LoginForm fixedEmail={email} />
      </Dialog>
      <Toaster />
    </>
  )
}

/** Without a session every page goes to «Entrar», remembering where it was. */
function ToLogin() {
  const [location] = useLocation()
  const search = useRawSearch()
  const here = `${location}${search ? `?${search}` : ''}`
  const target = location === '/' ? '/entrar' : `/entrar?next=${encodeURIComponent(here)}`
  return <Redirect to={target} replace />
}

function BackFromLogin() {
  const search = useRawSearch()
  return <Redirect to={safeReturnPath(new URLSearchParams(search).get('next'))} replace />
}

function PrivateRoutes() {
  return (
    <Switch>
      <Route path="/">
        <List />
      </Route>
      <Route path="/historial">
        <History />
      </Route>
      <Route path="/ajustes">
        <Settings />
      </Route>
      <Route path="/conectar">
        <Connect />
      </Route>
      <Route>
        <FullPageMessage
          title="Esta página no existe"
          actions={
            <Button variant="primary" onClick={() => window.location.assign('/')}>
              Volver a la lista
            </Button>
          }
        />
      </Route>
    </Switch>
  )
}
