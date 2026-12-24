import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The libraries change far less often than the app, so a browser keeps them across updates.
  build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'vendor', test: /node_modules\/(\.pnpm\/)?(react|react-dom|react-router|react-router-dom|scheduler|@tanstack|zod)[@+/]/ }] } } } },
  server: { port: 5174, strictPort: true, proxy: { '/api': { target: 'http://localhost:4000', rewrite: (p) => p.replace(/^\/api/, '') } } },
})
