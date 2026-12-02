import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Validation schemas and API types are shared with the server (single source of truth).
  resolve: { alias: { '@nb/shared': fileURLToPath(new URL('../server/src/shared/index.ts', import.meta.url)) } },
  server: {
    port: 5173,
    // The admin API is same-origin in production (reverse proxy); in development Vite proxies it.
    proxy: { '/api': { target: process.env.VITE_API_TARGET ?? 'http://localhost:4000', changeOrigin: false } },
  },
  build: { outDir: 'dist', sourcemap: false },
});
