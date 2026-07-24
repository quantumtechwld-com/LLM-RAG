import { defineConfig } from 'vite'
import { resolve } from 'node:path'

/**
 * Separate build for the embeddable chat widget — produces a single
 * dependency-free `widget.js` (IIFE) meant to be dropped into third-party
 * static sites via a plain <script> tag. Kept isolated from the main
 * `vite.config.ts` (React SPA) since the widget has no React/Tailwind/i18next
 * dependency and must stay as small as possible.
 */
export default defineConfig({
  build: {
    outDir: 'dist-widget',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: resolve(__dirname, 'widget/widget.ts'),
      name: 'DemoEngineWidget',
      formats: ['iife'],
      fileName: () => 'widget.js',
    },
  },
})
