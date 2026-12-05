import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from './Button'
import { FullPageMessage } from './FullPageMessage'

interface State {
  error: Error | null
}

/** A rendering error never leaves a blank page: a calm message and a way out. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Error en la interfaz:', error, info.componentStack)
  }

  override render() {
    if (!this.state.error) return this.props.children
    return (
      <FullPageMessage
        title="Algo salió mal"
        actions={
          <>
            <Button variant="primary" onClick={() => window.location.assign('/')}>
              Volver a la lista
            </Button>
            <Button onClick={() => window.location.reload()}>Recargar</Button>
          </>
        }
      >
        Tu lista sigue a salvo.
      </FullPageMessage>
    )
  }
}
