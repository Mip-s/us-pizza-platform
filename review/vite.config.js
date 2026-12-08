import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Built under /review so it works inside the Operations hub (which forwards /review/* here)
export default defineConfig({
  base: '/review/',
  plugins: [react()],
  publicDir: 'static',
  server: { proxy: { '/review/api': 'http://127.0.0.1:8787' } },
});
