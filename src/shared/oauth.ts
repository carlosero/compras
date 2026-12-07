// OAuth 2.1 for connecting Claude: what the «Conectar» screen and Ajustes ›
// «Apps conectadas» exchange with the server (see docs/ARCHITECTURE.md).

/** The only scope there is: the MCP, with everything its tools do. */
export const OAUTH_SCOPE = 'mcp'

/** What a client that registered without a name is called on screen. */
export const UNNAMED_CLIENT = 'App sin nombre'

/**
 * GET /api/oauth/client?client_id=…&redirect_uri=…: who is asking and where
 * the answer goes, for «Conectar». 404 if the client is unknown, 400 if that
 * redirect_uri is not one it registered.
 */
export interface OAuthClientResponse {
  /** The name the client registered with, or UNNAMED_CLIENT: its own word. */
  clientName: string
  /**
   * The host the browser goes back to after «Permitir» or «Cancelar», as the
   * URL parser reads the registered redirect_uri: where the code really goes,
   * whatever the name says.
   */
  redirectHost: string
}

/**
 * POST /api/oauth/authorize: the decision on «Conectar». The server validates
 * the whole request again (as GET /oauth/authorize did) before answering.
 */
export interface AuthorizeDecisionBody {
  /** «Permitir» (true) or «Cancelar» (false). */
  approve: boolean
  /** The query of /conectar as it arrived, without the leading «?». */
  query: string
}

/**
 * Where to go next: the client's redirect_uri with `code` and `state`, or with
 * `error` (access_denied after «Cancelar»). The browser goes there with
 * location.assign: CSP `form-action 'self'` would stop a form from leaving.
 */
export interface AuthorizeDecisionResponse {
  redirectTo: string
}

/** One app connected by OAuth, as Ajustes › «Apps conectadas» shows it. */
export interface ConnectionInfo {
  clientId: string
  /** The name the client registered with, or UNNAMED_CLIENT. */
  clientName: string
  /** When the account first allowed it (its oldest live token). */
  connectedAt: string
  /** null until it is used on /mcp. */
  lastUsedAt: string | null
}

/** GET /api/connections. DELETE /api/connections/:clientId → 204, or 404. */
export interface ConnectionsResponse {
  /** Most recently connected first. */
  connections: ConnectionInfo[]
}
