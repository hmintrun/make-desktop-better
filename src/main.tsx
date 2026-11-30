import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles/liquid-glass.css';
import { initTauriLiquidAPI } from './lib/tauri-api';
import { App } from './App';

initTauriLiquidAPI();

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
