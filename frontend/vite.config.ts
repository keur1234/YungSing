import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Dev server proxies the FastAPI backend (python -m youngsing.main on :8765).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8765',
      '/ws': { target: 'ws://127.0.0.1:8765', ws: true },
    },
  },
  build: { chunkSizeWarningLimit: 900 },
})
