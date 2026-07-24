import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, '../shared'),
      '@components': resolve(__dirname, 'src/components'),
      '@hooks': resolve(__dirname, 'src/hooks'),
      '@pages': resolve(__dirname, 'src/pages'),
      '@api': resolve(__dirname, 'src/api'),
      '@lib': resolve(__dirname, 'src/lib'),
    },
  },
  server: {
    port: 5173,
    // Polling required for file-watching in Docker on Windows (inotify not forwarded via bind mounts)
    watch: {
      usePolling: true,
      interval: 300,
    },
    proxy: {
      // Forward /api/* requests to the Express server during development
      // In Docker, VITE_API_TARGET is set to http://server:3001 via docker-compose
      '/api': {
        target: process.env['VITE_API_TARGET'] ?? 'http://localhost:3001',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})