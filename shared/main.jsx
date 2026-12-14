// Shared by review, maintenance, grn and exception: copied into each app's src/ by scripts/sync-shared.mjs.
// Edit this file, never the copies.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);
