import { StrictMode, Component } from 'react';
import { createRoot } from 'react-dom/client';
import { MsalProvider } from '@azure/msal-react';
import { msalInstance } from './auth/msalConfig';
import { AuthProvider } from './context/AuthContext';
import './index.css';
import App, { ErrorBoundary } from './App.jsx';

// If the app hasn't mounted within 8 s (e.g. MSAL promise hangs due to
// stale auth state from a previous build), clear storage and reload once.
const _failsafe = setTimeout(() => {
  const root = document.getElementById('root');
  if (root && root.children.length === 0) {
    localStorage.clear();
    sessionStorage.clear();
    window.location.reload();
  }
}, 8000);

msalInstance.initialize()
  .then(() => {
    clearTimeout(_failsafe);
    createRoot(document.getElementById('root')).render(
      <StrictMode>
        <ErrorBoundary>
          <MsalProvider instance={msalInstance}>
            <AuthProvider>
              <App />
            </AuthProvider>
          </MsalProvider>
        </ErrorBoundary>
      </StrictMode>,
    );
  })
  .catch(() => {
    clearTimeout(_failsafe);
    // Clear stale MSAL state and reload — but only once to avoid a loop.
    // Use localStorage (not sessionStorage) so the flag survives the reload.
    if (!localStorage.getItem('vmm_msal_reset')) {
      localStorage.setItem('vmm_msal_reset', '1');
      localStorage.removeItem('msal.interaction.status');   // clear known stale MSAL keys
      sessionStorage.clear();
      window.location.reload();
    } else {
      // Second failure — just show a plain error rather than looping.
      localStorage.removeItem('vmm_msal_reset');
      const root = document.getElementById('root');
      if (root) root.innerHTML = '<div style="padding:32px;font-family:sans-serif;color:#7f1d1d"><h2>Sign-in service unavailable</h2><p>Please clear your browser cache and reload, or try a different browser.</p><button onclick="localStorage.clear();sessionStorage.clear();location.reload()" style="margin-top:12px;padding:8px 20px;background:#7c3aed;color:#fff;border:none;border-radius:6px;cursor:pointer">Reset &amp; Reload</button></div>';
    }
  });
