import { useEffect, useState } from 'react';
import { ArrowRight, Terminal } from 'lucide-react';

interface LoadingScreenProps {
  visible: boolean;
  title: string;
  subtitle: string;
  image?: string;
  onSkip: () => void;
}

export function LoadingScreen({
  visible,
  title,
  subtitle,
  image,
  onSkip,
}: LoadingScreenProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [progress, setProgress] = useState(18);

  useEffect(() => {
    setImgFailed(false);
  }, [image]);

  useEffect(() => {
    if (!visible) return;
    setProgress(24);
    const t1 = window.setTimeout(() => setProgress(68), 160);
    const t2 = window.setTimeout(() => setProgress(100), 440);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading LMOD-FREE"
      className="terminal-grid-bg fixed inset-0 z-50 flex flex-col items-center justify-center bg-[var(--bg-color)] px-5 text-center"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(220,38,38,0.14)_0%,transparent_58%)]"
      />

      <div className="relative w-full max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-8 shadow-2xl">
        <div className="mx-auto mb-5 flex h-20 w-20 items-center justify-center overflow-hidden rounded-xl border border-red-500/40 bg-red-950/30 shadow-[0_0_28px_rgba(220,38,38,0.2)]">
          {image && !imgFailed ? (
            <img
              src={image}
              alt={title || 'LMOD-FREE'}
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="h-14 w-14 object-contain"
            />
          ) : (
            <Terminal className="h-9 w-9 text-[var(--primary)]" />
          )}
        </div>

        <h1 className="font-display mb-2 text-2xl font-bold tracking-tight text-[var(--text-main)] text-balance">
          {title || 'Welcome to LMOD-FREE'}
        </h1>

        <p className="mb-6 text-sm leading-relaxed text-[var(--text-muted)]">
          {subtitle || 'Your verified destination for .zip, .apk, .xapk, and .lua game mods'}
        </p>

        <div className="mb-2 flex items-center justify-between text-xs text-[var(--text-muted)]">
          <span>Preparing catalog</span>
          <span className="font-mono-tabular font-semibold text-red-400">{progress}%</span>
        </div>

        <div className="mb-6 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-elevated)]">
          <div
            className="h-full w-full origin-left rounded-full bg-gradient-to-r from-red-700 via-red-500 to-rose-400 transition-transform duration-300 ease-out"
            style={{ transform: `scaleX(${Math.max(0.05, progress / 100)})` }}
          />
        </div>

        <button
          type="button"
          onClick={onSkip}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-5 py-2 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] hover:text-red-400 cursor-pointer whitespace-nowrap shrink-0"
        >
          <span>Enter Store</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
