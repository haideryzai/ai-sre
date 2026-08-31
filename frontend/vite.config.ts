import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Backend (Node/Express) owns these path prefixes. Proxy them in dev so the SPA
// can use same-origin relative URLs (and EventSource SSE) against :4000.
const backendPrefixes = [
  '/auth',
  '/me',
  '/orgs',
  '/servers',
  '/agents',
  '/investigations',
  '/metrics',
  '/audit',
  '/actions',
  '/policies',
  '/health',
]

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: Object.fromEntries(
      backendPrefixes.map((p) => [
        p,
        { target: 'http://localhost:4000', changeOrigin: true },
      ]),
    ),
  },
})
