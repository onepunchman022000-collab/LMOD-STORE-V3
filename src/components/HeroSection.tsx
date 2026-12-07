import { ArrowDownRight, ShieldCheck } from 'lucide-react';
import { AnimatedNumber } from './AnimatedNumber';

interface HeroSectionProps {
  heroTitle: string;
  heroSubtitle: string;
  modsCount: number;
  downloadsCount: number;
  visitsCount: number;
  onBrowseMods: () => void;
  onOpenSafety: () => void;
}

export function HeroSection({
  heroTitle,
  heroSubtitle,
  modsCount,
  downloadsCount,
  visitsCount,
  onBrowseMods,
  onOpenSafety,
}: HeroSectionProps) {
  const parts = heroTitle.split('Game Mods');

  return (
    <section className="mx-auto w-full max-w-6xl px-4 pt-10 pb-8 text-center md:pt-14 md:pb-10">
      <p className="mb-4 text-xs font-medium text-[var(--text-muted)]">
        <span className="font-mono-tabular font-semibold text-[var(--text-main)]">{modsCount}</span>{' '}
        verified releases
        <span aria-hidden="true" className="mx-2 text-[var(--primary)]">
          ·
        </span>
        <span className="font-mono-tabular font-semibold text-[var(--text-main)]">
          {downloadsCount.toLocaleString()}
        </span>{' '}
        total downloads
        <span aria-hidden="true" className="mx-2 text-[var(--primary)]">
          ·
        </span>
        <span>.zip, .apk, .xapk &amp; .lua ready</span>
      </p>

      <h1 className="font-display mx-auto mb-3.5 max-w-3xl text-3xl font-bold leading-tight tracking-tight text-balance md:text-5xl">
        {parts.length > 1 ? (
          <>
            {parts[0]}
            <span className="text-[var(--primary)]">Game Mods</span>
            {parts[1]}
          </>
        ) : (
          heroTitle
        )}
      </h1>

      <p className="mx-auto mb-7 max-w-2xl text-sm leading-relaxed text-[var(--text-muted)] md:text-base">
        {heroSubtitle}
      </p>

      <div className="mb-10 flex flex-wrap justify-center gap-3">
        <button
          type="button"
          onClick={onBrowseMods}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--primary)] px-6 py-2.5 text-sm font-bold text-white transition duration-150 hover:bg-[var(--primary-hover)] cursor-pointer whitespace-nowrap shrink-0"
        >
          <span>Browse Catalog</span>
          <ArrowDownRight className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={onOpenSafety}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-6 py-2.5 text-sm font-semibold text-[var(--text-main)] transition duration-150 hover:border-[var(--primary)] cursor-pointer whitespace-nowrap shrink-0"
        >
          <ShieldCheck className="h-4 w-4 text-emerald-500" />
          <span>Safety &amp; Verification</span>
        </button>
      </div>

      <div className="mx-auto grid max-w-2xl grid-cols-3 divide-x divide-[var(--border)] border-y border-[var(--border)] bg-[var(--card-bg)]/60 py-4 rounded-xl">
        <div className="flex flex-col items-center px-3">
          <AnimatedNumber
            value={downloadsCount}
            className="font-mono-tabular text-2xl font-bold text-[var(--text-main)] md:text-3xl"
          />
          <span className="mt-1 text-xs font-medium text-[var(--text-muted)]">Downloads</span>
        </div>
        <div className="flex flex-col items-center px-3">
          <AnimatedNumber
            value={visitsCount}
            className="font-mono-tabular text-2xl font-bold text-[var(--text-main)] md:text-3xl"
          />
          <span className="mt-1 text-xs font-medium text-[var(--text-muted)]">Store Visits</span>
        </div>
        <div className="flex flex-col items-center px-3">
          <AnimatedNumber
            value={modsCount}
            className="font-mono-tabular text-2xl font-bold text-[var(--primary)] md:text-3xl"
          />
          <span className="mt-1 text-xs font-medium text-[var(--text-muted)]">Available Mods</span>
        </div>
      </div>
    </section>
  );
}
