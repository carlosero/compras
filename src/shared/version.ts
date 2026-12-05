// Replaced at build time by Vite and tsup (see `define` in their configs).
// When the server runs from source with tsx, the constant does not exist.
declare const __APP_VERSION__: string | undefined

export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'
