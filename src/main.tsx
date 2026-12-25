import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import '@fontsource/vazirmatn/400.css';
import '@fontsource/vazirmatn/500.css';
import '@fontsource/vazirmatn/600.css';
import '@fontsource/vazirmatn/700.css';
import '@fontsource/vazirmatn/800.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@fontsource/ibm-plex-mono/700.css';
import App from './App.tsx';
import './index.css';

const winAny = typeof window !== 'undefined' ? (window as any) : {};
const isDesktopWrapper =
  Boolean(winAny.__ANBARMEH_ELECTRON__?.isElectron) ||
  Boolean(winAny.__TAURI__ || winAny.__TAURI_IPC__ || winAny.__TAURI_METADATA__) ||
  (typeof window !== 'undefined' &&
    (window.location.hostname === 'tauri.localhost' ||
      window.location.protocol === 'tauri:' ||
      /\belectron\//i.test(navigator.userAgent || '')));

// Register PWA Service Worker ONLY in regular secure web browser contexts (never inside Electron/Tauri or plain HTTP LAN)
if (
  !isDesktopWrapper &&
  typeof window !== 'undefined' &&
  window.isSecureContext &&
  'serviceWorker' in navigator
) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then(
      (registration) => {
        if (process.env.NODE_ENV !== 'development') {
          console.log('[PWA] ServiceWorker registered with scope:', registration.scope);
        }
      },
      () => {
        // Silently ignore in environments where service worker assets are unavailable
      }
    );
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
