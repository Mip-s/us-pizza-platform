import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Built under /maintenance so it works inside the Operations hub (which forwards /maintenance/* here)
export default defineConfig({
  base: '/maintenance/',
  plugins: [react()],
  publicDir: 'static',
});
