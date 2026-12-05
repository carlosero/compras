// Zod as the rest of the code uses it: messages in Spanish, and no compiled
// parsers. Compiling uses `new Function`, which the Content Security Policy of
// the app forbids in the browser (and the browser reports each attempt).
import { z } from 'zod'

z.config({ ...z.locales.es(), jitless: true })

export { z }
