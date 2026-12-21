import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import { installShortcuts } from './shortcuts.js';

installShortcuts(); // Ctrl+F or / = search box, Esc clears it, back-to-top button (shared/shortcuts.js)

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
