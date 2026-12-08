import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { chunks } from '../shared/vite-chunks.mjs';

export default defineConfig({
  plugins: [react()],
  build: chunks, // libraries in their own cached files (shared/vite-chunks.mjs)
  // Static files (logo, manifest) copied as-is to the site root
  publicDir: 'static',
  server: {
    // `npm run dev`: send /api/* to `wrangler dev` (port 8787) once the Worker has endpoints
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
});
