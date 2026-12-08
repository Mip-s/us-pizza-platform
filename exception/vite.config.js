import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { chunks } from '../shared/vite-chunks.mjs';

// Built under /exception so it works inside the Operations hub (which forwards /exception/* here)
export default defineConfig({
  base: '/exception/',
  plugins: [react()],
  build: chunks, // libraries in their own cached files (shared/vite-chunks.mjs)
  publicDir: 'static',
  server: { proxy: { '/exception/api': 'http://127.0.0.1:8787' } },
});
