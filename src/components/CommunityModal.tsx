import { Bell, ChevronRight, Link as LinkIcon, X } from 'lucide-react';
import type { CommunityLink } from '../types/mod';

interface CommunityModalProps {
  open: boolean;
  links: CommunityLink[];
  onClose: () => void;
}

export function CommunityModal({ open, links, onClose }: CommunityModalProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Join Our Community"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--nav-bg)] px-5 py-4">
          <h2 className="font-display text-lg font-bold">Join Our Community</h2>
          <button
            type="button"
            aria-label="Close community modal"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--text-main)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          <p className="mb-4 text-xs text-[var(--text-muted)]">
            Connect with us for the latest mods, .zip releases, updates, and support.
          </p>

          <div className="space-y-2.5">
            {links.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--text-muted)]">No links added yet.</p>
            ) : (
              links.map((link, idx) => (
                <a
                  key={link.id || idx}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--bg-color)] p-3.5 transition hover:border-[var(--primary)]"
                >
                  <div className="flex items-center gap-3">
                    {link.image ? (
                      <img
                        src={link.image}
                        alt={link.name}
                        referrerPolicy="no-referrer"
                        className="h-10 w-10 rounded-lg border border-[var(--border)] object-cover"
                      />
                    ) : (
                      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--primary)] text-white">
                        <LinkIcon className="h-4 w-4" />
                      </div>
                    )}
                    <div>
                      <p className="text-sm font-bold">{link.name}</p>
                      <p className="max-w-56 truncate text-xs text-[var(--text-muted)]">{link.url}</p>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
                </a>
              ))
            )}
          </div>

          <div className="mt-4 flex items-center gap-2.5 rounded-lg border border-red-500/25 bg-red-950/20 p-3 text-xs">
            <Bell className="h-4 w-4 shrink-0 text-[var(--primary)]" />
            <span>Get instant notifications for new mods.</span>
          </div>
        </div>
      </div>
    </div>
  );
}
