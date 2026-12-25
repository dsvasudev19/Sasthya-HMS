import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** Writes sw.js: which files the offline screens are made of, found by following the imports of this build, and a version made from them. */
const offlineFiles = (): Plugin => ({
  name: 'hms-offline-files', apply: 'build', enforce: 'post',
  generateBundle: {
    order: 'post',
    handler(_, bundle) {
      const files = new Set<string>(), css = Object.keys(bundle).filter((f) => f.endsWith('.css'))
      const follow = (name: string) => { const c = bundle[name]; if (!c || c.type !== 'chunk' || files.has(name)) return; files.add(name); c.imports.forEach(follow) }
      for (const [name, c] of Object.entries(bundle)) if (c.type === 'chunk' && (c.isEntry || /\/pages\/(OfflineDesk|Login)\.tsx$/.test(c.facadeModuleId ?? ''))) follow(name)
      if (![...files].some((f) => /OfflineDesk/.test(f))) this.error('The offline screens were not found in this build')
      const fonts = Object.keys(bundle).filter((f) => /(^|\/)(inter|plus-jakarta-sans)-latin-wght-normal[^/]*\.woff2$/.test(f))
      const html = bundle['index.html'], list = ['/index.html', '/favicon.svg', '/manifest.webmanifest', ...[...files, ...css, ...fonts].sort().map((f) => `/${f}`)]
      const version = createHash('sha256').update(JSON.stringify(list)).update(html?.type === 'asset' ? html.source : '').digest('hex').slice(0, 12)
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: readFileSync(new URL('./sw.template.js', import.meta.url), 'utf8').replace('__VERSION__', version).replace('__FILES__', JSON.stringify(list)) })
    },
  },
})

export default defineConfig({
  plugins: [react(), tailwindcss(), offlineFiles()],
  // The libraries change far less often than the app, so a browser keeps them across updates.
  build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'vendor', test: /node_modules\/(\.pnpm\/)?(react|react-dom|react-router|react-router-dom|scheduler|@tanstack|zod)[@+/]/ }] } } } },
  server: { port: 5173, strictPort: true, proxy: { '/api': { target: 'http://localhost:4000', rewrite: (p) => p.replace(/^\/api/, '') } } },
})
