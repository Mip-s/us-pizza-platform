import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { chunks } from '../shared/vite-chunks.mjs';

// Built under /maintenance so it works inside the Operations hub (which forwards /maintenance/* here)
export default defineConfig({
  base: '/maintenance/',
  plugins: [react()],
  build: chunks, // libraries in their own cached files (shared/vite-chunks.mjs)
  publicDir: 'static',
});
