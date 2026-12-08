import { readFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const BASE = '/admin/'
const EARLY_THEME_SOURCE = 'src/app/theme-early.js'
const EARLY_THEME_NAME = 'theme.js'

// A classic script in the head runs before the first paint; a module script would run after it.
function earlyTheme(): Plugin {
  let building = false
  return {
    name: 'ayumi-early-theme',
    configResolved(config) {
      building = config.command === 'build'
    },
    buildStart() {
      if (!building) return
      const source = readFileSync(new URL(`./${EARLY_THEME_SOURCE}`, import.meta.url), 'utf8')
      this.emitFile({ type: 'asset', name: EARLY_THEME_NAME, source })
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, context) {
        const emitted = Object.values(context.bundle ?? {}).find(
          (output) => output.type === 'asset' && output.names.includes(EARLY_THEME_NAME),
        )
        const src = `${BASE}${emitted ? emitted.fileName : EARLY_THEME_SOURCE}`
        return [{ tag: 'script', attrs: { src }, injectTo: 'head' }]
      },
    },
  }
}

export default defineConfig({
  base: BASE,
  plugins: [react(), tailwindcss(), earlyTheme()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    sourcemap: false,
    target: 'es2023',
  },
})
