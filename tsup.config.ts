import { defineConfig } from 'tsup'
import pkg from './package.json' with { type: 'json' }

// The server is bundled into a single ESM file. Packages listed in
// `dependencies` stay external and are installed in the production image.
export default defineConfig({
  entry: { index: 'src/server/index.ts' },
  outDir: 'dist/server',
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  clean: true,
  sourcemap: true,
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
})
