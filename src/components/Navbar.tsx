import { Moon, Shield, Sun, Terminal } from 'lucide-react';

interface NavbarProps {
  logoText: string;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenCommunity: () => void;
  onOpenAdmin: () => void;
  onOpenSafety?: () => void;
}

export function Navbar({
  logoText,
  theme,
  onToggleTheme,
  onOpenCommunity,
  onOpenAdmin,
  onOpenSafety,
}: NavbarProps) {
  return (
    <header className="sticky top-0 left-0 z-40 w-full border-b border-[var(--border-strong)] bg-[var(--nav-bg)]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-2.5 sm:gap-8">
        {/* Zone 1: Brand Wordmark */}
        <a
          href="/"
          className="font-display flex items-center gap-2.5 text-base sm:text-lg font-bold tracking-tight text-[var(--text-main)] whitespace-nowrap shrink-0 transition-colors hover:text-[var(--accent-bright)]"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-500/40 bg-red-950/35 text-[var(--primary)]">
            <Terminal className="h-4 w-4" />
          </span>
          <span>{logoText || 'LMOD-FREE'}</span>
        </a>

        {/* Zone 2: Clean Typography Links */}
        <nav
          aria-label="Primary Navigation"
          className="hidden md:flex items-center gap-6 text-sm font-medium text-[var(--text-muted)]"
        >
          <a
            href="#mods-section"
            className="hover:text-[var(--text-main)] transition-colors whitespace-nowrap shrink-0"
          >
            Catalog
          </a>
          <button
            type="button"
            onClick={onOpenCommunity}
            className="hover:text-[var(--text-main)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Channels
          </button>
          {onOpenSafety && (
            <button
              type="button"
              onClick={onOpenSafety}
              className="hover:text-[var(--text-main)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Safety
            </button>
          )}
        </nav>

        {/* Zone 3: Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenCommunity}
            className="md:hidden inline-flex h-9 items-center rounded-lg border border-[var(--border)] bg-[var(--card-bg)] px-3 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer whitespace-nowrap shrink-0"
          >
            Channels
          </button>

          <a
            href="/ផហថិក៦៧្នបហលល្ថរតុិ្កវងហកលលម"
            onClick={(e) => {
              e.preventDefault();
              onOpenAdmin();
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] whitespace-nowrap shrink-0"
          >
            <Shield className="h-3.5 w-3.5" />
            <span>Admin</span>
          </a>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--card-bg)] text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer shrink-0"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 text-amber-400" />
            ) : (
              <Moon className="h-4 w-4 text-red-700" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
