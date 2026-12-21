// One lint setup for every app (run from the repo root: npm run lint). Catches real mistakes (undefined names,
// unused code, broken React hooks); it doesn't enforce style. Formatting: Prettier (.prettierrc), on changed files only.
import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.wrangler/**', '**/.wstate/**', 'modal/**', 'hub/static/f/**',
      // copies made by scripts/sync-shared.mjs (lint shared/ instead)
      '*/src/i18n.js', '*/src/AccountMenu.jsx', '*/src/sticky.js', '*/src/platform.js', '*/src/shortcuts.js', '*/static/sw.js',
      'uptime/public/sw.js', '*/scripts/i18n-check.mjs', '*/worker/webpush.js', '{review,grn,maintenance,exception}/src/{hooks.js,Paged.jsx,LangSelect.jsx,main.jsx}', '*/worker/sb-client.js', 'uptime/worker/lan-macs.generated.js'],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.serviceworker, ...globals.node },
    },
    plugins: { react, 'react-hooks': reactHooks },
    settings: { react: { version: 'detect' } },
    rules: {
      'react/jsx-uses-vars': 'error',
      'react/jsx-uses-react': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['**/*.test.{js,jsx,mjs}', '**/test/**', 'uptime/src/setupTests.js'],
    languageOptions: { globals: { ...globals.vitest } },
  },
];
