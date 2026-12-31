import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      name: 'paper-shaders-notices',
      apply: 'build',
      generateBundle() {
        // Both Paper packages ship the same notices. Include them in the web distribution too.
        for (const name of ['LICENSE', 'NOTICE']) {
          const source = readFileSync(new URL(`./node_modules/@paper-design/shaders-react/${name}`, import.meta.url))
          this.emitFile({ type: 'asset', fileName: `assets/paper-shaders-${name}.txt`, source })
        }
      },
    },
  ],
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8787' } },
})
