import { CheckCircle2, Lock, ShieldCheck, X } from 'lucide-react';

interface SafeModsModalProps {
  open: boolean;
  safePromise: string;
  safeRules: string;
  onClose: () => void;
}

export function SafeModsModal({
  open,
  safePromise,
  safeRules,
  onClose,
}: SafeModsModalProps) {
  if (!open) return null;

  const rules = safeRules
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Safe Mods Promise"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative w-full max-w-lg rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-6 shadow-2xl">
        <button
          type="button"
          aria-label="Close safety modal"
          onClick={onClose}
          className="absolute top-3.5 right-3.5 flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--bg-color)] text-[var(--text-muted)] hover:bg-[var(--primary)] hover:text-white cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-2 flex items-center gap-2.5">
          <ShieldCheck className="h-7 w-7 text-emerald-500" />
          <h2 className="font-display text-xl font-bold">Safe Mods Promise</h2>
        </div>

        <p className="mb-5 text-xs text-[var(--text-muted)]">
          From Loch, to every player who downloads here
        </p>

        <div className="mb-5 border-t border-[var(--border)] pt-4">
          <h3 className="mb-1.5 flex items-center gap-2 text-sm font-bold">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            Our promise
          </h3>
          <p className="text-xs leading-relaxed text-[var(--text-muted)]">{safePromise}</p>
        </div>

        <div className="border-t border-[var(--border)] pt-4">
          <h3 className="mb-1.5 flex items-center gap-2 text-sm font-bold">
            <Lock className="h-4 w-4 text-amber-400" />
            How to stay safe
          </h3>
          <ul className="list-disc space-y-1.5 pl-5 text-xs text-[var(--text-muted)]">
            {rules.map((rule, i) => (
              <li key={i}>{rule}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
