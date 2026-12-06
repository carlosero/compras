// Personal tokens (cpat_…): for the tools that let you set a header, such as
// Claude Code or curl. Shapes of /api/tokens, for the client and the server.

import { collapse } from './text'
import { z } from './zod'

export const PERSONAL_TOKEN_PREFIX = 'cpat_'
export const TOKEN_NAME_MAX = 60
export const MAX_TOKENS_PER_ACCOUNT = 20

export interface PersonalTokenInfo {
  id: string
  /** Where it is used, as its owner named it: «Claude Code (portátil)». */
  name: string
  createdAt: string
  /** null until it is used. */
  lastUsedAt: string | null
}

export interface TokensResponse {
  /** Newest first. */
  tokens: PersonalTokenInfo[]
}

/** POST /api/tokens: the only time the token itself is seen (the server keeps its hash). */
export interface CreatedTokenResponse extends PersonalTokenInfo {
  token: string
}

export const createTokenBodySchema = z.object({
  name: z
    .string('Ponle un nombre al token.')
    .refine(
      (text) => !text.includes('\u0000'),
      'El nombre lleva un carácter que no se puede guardar.',
    )
    .transform(collapse)
    .pipe(
      z
        .string()
        .min(1, 'Ponle un nombre: dónde lo vas a usar.')
        .max(TOKEN_NAME_MAX, `El nombre puede tener como mucho ${TOKEN_NAME_MAX} caracteres.`),
    ),
})

export type CreateTokenBody = z.input<typeof createTokenBodySchema>
