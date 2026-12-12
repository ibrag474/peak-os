import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@peak-os/ui/tokens.css';
import './styles/global.css';
import { App } from './App';

const root = document.getElementById('root');
if (!root) throw new Error('Settings root is missing.');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
