import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vitest/config'
import pkg from './package.json' with { type: 'json' }

// In development the server (port 3000) answers everything that is not the
// client. Vite forwards it keeping the browser's Host, so the CSRF check
// (Origin = Host) and the OAuth addresses work as in production.
const toServer = { target: 'http://localhost:3000', changeOrigin: false }

// The paths the server answers (see src/server/static.ts): the service worker
// never answers a navigation to them with the app.
const SERVER_PATHS = /^\/(api|mcp|oauth|\.well-known)(\/|$)/

export default defineConfig({
  plugins: [
    react(),
    // Installable app. The service worker precaches the build and answers
    // every navigation with index.html, so the app opens without a network;
    // the API never goes through its cache. A new version waits until the
    // person taps «Actualizar» (src/client/pwa/).
    VitePWA({
      registerType: 'prompt',
      manifest: {
        id: '/',
        name: 'Compras',
        short_name: 'Compras',
        description: 'Tu lista de compras, ordenada como la tienda.',
        lang: 'es',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#f6f5f1',
        background_color: '#f6f5f1',
        // Made from public/favicon.svg with `npm run icons`.
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      includeAssets: ['favicon.svg', 'apple-touch-icon-180x180.png'],
      workbox: {
        // The icons come from the manifest and includeAssets. Of the font, only
        // the Latin subsets: the others load only if a page needs them.
        globPatterns: ['**/*.{js,css,html}', '**/inter-latin-*.woff2'],
        navigateFallbackDenylist: [SERVER_PATHS],
      },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': toServer,
      '/mcp': toServer,
      '/oauth': toServer,
      '/.well-known': toServer,
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
  },
  test: {
    projects: [
      {
        test: {
          name: 'server',
          environment: 'node',
          include: ['src/server/**/*.test.ts', 'src/shared/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'client',
          environment: 'jsdom',
          include: ['src/client/**/*.test.{ts,tsx}'],
          setupFiles: ['src/client/test/setup.ts'],
        },
      },
    ],
  },
})
