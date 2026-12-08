import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { chunks } from '../shared/vite-chunks.mjs';

// Built under /grn so it works inside the Operations hub (which forwards /grn/* here)
export default defineConfig({
  base: '/grn/',
  plugins: [react()],
  build: chunks, // libraries in their own cached files (shared/vite-chunks.mjs)
  publicDir: 'static',
  server: { proxy: { '/grn/api': 'http://127.0.0.1:8787' } },
});
