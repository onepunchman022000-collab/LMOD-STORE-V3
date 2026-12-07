import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('LMOD-FREE render error:', error, info);
  }

  private handleResetAndReload = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // ignore cleanup failures
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="terminal-grid-bg flex min-h-screen flex-col items-center justify-center bg-[#070405] p-6 text-center text-[#f9f1f2]">
          <div className="w-full max-w-md rounded-xl border border-[#5c1d27] bg-[#13090c] p-6 shadow-2xl">
            <p className="font-mono-tabular mb-2 text-xs font-bold tracking-widest text-red-400 uppercase">
              Recovery Mode
            </p>
            <h1 className="font-display mb-2 text-xl font-bold">Display Interrupted</h1>
            <p className="mb-5 text-xs leading-relaxed text-[#a68b91]">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={this.handleResetAndReload}
              className="rounded-lg bg-[#dc2626] px-5 py-2.5 text-xs font-bold text-white transition hover:bg-[#b91c1c] cursor-pointer"
            >
              Reset Cache &amp; Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

window.addEventListener('vite:preloadError', () => {
  try {
    if (!sessionStorage.getItem('lmod_preload_reload')) {
      sessionStorage.setItem('lmod_preload_reload', '1');
      window.location.reload();
    }
  } catch {
    window.location.reload();
  }
});

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);
