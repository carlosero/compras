// Makes the app icons from public/favicon.svg with the Chromium that Playwright
// already has (no image library to install). After changing the favicon, run
// `npm run icons` and commit the PNGs.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const PUBLIC = join(import.meta.dirname, '..', 'public')
const favicon = readFileSync(join(PUBLIC, 'favicon.svg'), 'utf8')

// The favicon is a rounded square (its first <rect>) with the drawing on top.
const background = favicon.match(/<rect\b[^>]*\bfill="([^"]+)"/)?.[1]
const drawing = favicon
  .replace(/^[\s\S]*?<svg\b[^>]*>/, '')
  .replace(/<\/svg>\s*$/, '')
  .replace(/<title>[\s\S]*?<\/title>/, '')
  .replace(/<rect\b[^>]*\/>/, '')
if (!background || !drawing.trim()) {
  throw new Error('favicon.svg: expected a <rect> background and a drawing on it')
}

/** The drawing on a square without rounded corners, scaled from its center. */
function fullBleed(scale: number): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">',
    `<rect width="64" height="64" fill="${background}"/>`,
    `<g transform="translate(32 32) scale(${scale}) translate(-32 -32)">${drawing}</g>`,
    '</svg>',
  ].join('')
}

const ICONS = [
  // The favicon as it is, for everything that shows the icon whole.
  { file: 'pwa-192x192.png', size: 192, svg: favicon },
  { file: 'pwa-512x512.png', size: 512, svg: favicon },
  // Android cuts it to its own shape: what matters stays in the central circle (80 %).
  { file: 'maskable-icon-512x512.png', size: 512, svg: fullBleed(0.85) },
  // iOS rounds the corners itself, and turns transparent ones black.
  { file: 'apple-touch-icon-180x180.png', size: 180, svg: fullBleed(1) },
]

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  for (const { file, size, svg } of ICONS) {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(
      `<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
    )
    await page.locator('svg').screenshot({ path: join(PUBLIC, file), omitBackground: true })
    process.stdout.write(`public/${file}\n`)
  }
} finally {
  await browser.close()
}
