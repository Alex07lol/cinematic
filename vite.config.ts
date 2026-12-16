import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/jellyfin': { target: 'http://localhost:8096', changeOrigin: true, rewrite: path => path.replace(/^\/jellyfin/, '') } } },
})
