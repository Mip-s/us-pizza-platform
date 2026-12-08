import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { chunks } from '../shared/vite-chunks.mjs';

// Built under /uptime so it works inside the Operations hub. Output goes to build/ (the root build script and
// the old wrangler.jsonc read it from there). .env keeps the REACT_APP_* names from the Create React App days.
export default defineConfig({
  base: '/uptime/',
  plugins: [react(), legacyManifest()],
  envPrefix: ['VITE_', 'REACT_APP_'],
  build: { outDir: 'build', ...chunks },
  server: { proxy: { '/uptime/api': 'http://127.0.0.1:8787' } },
  // page tests only (src/); the Worker tests use node --test (npm run test:worker)
  test: { environment: 'jsdom', globals: true, setupFiles: './src/setupTests.js', include: ['src/**/*.test.{js,jsx}'] },
});

// Pages still open from the Create React App build check asset-manifest.json for a new version. Keep writing one
// (main.js = the new entry) so those pages reload into this build. Safe to delete after a few weeks.
function legacyManifest() {
  return {
    name: 'legacy-asset-manifest',
    generateBundle(_, bundle) {
      const entry = Object.values(bundle).find((c) => c.type === 'chunk' && c.isEntry);
      if (!entry) return;
      this.emitFile({
        type: 'asset',
        fileName: 'asset-manifest.json',
        source: JSON.stringify({ files: { 'main.js': `/uptime/${entry.fileName}` } }),
      });
    },
  };
}
