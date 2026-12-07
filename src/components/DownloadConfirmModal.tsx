import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  FileCode2,
  FolderOpen,
  HardDrive,
  Smartphone,
  X,
} from 'lucide-react';
import type { ModItem } from '../types/mod';
import {
  getModPackageExtension,
  getModPackages,
  getPackageExtension,
  type PackageExtension,
} from '../utils/modUtils';

interface DownloadConfirmModalProps {
  mod: ModItem | null;
  onCancel: () => void;
  onConfirm: (mod: ModItem, selectedFormat?: PackageExtension | null) => void;
}

const PRE_DOWNLOAD_TIPS = [
  {
    icon: AlertTriangle,
    title: '1. Uninstall the Original Game First',
    detail:
      'Remove the existing Manok Na Pula app or any older version from your device before installing the new .apk / .xapk to avoid signature conflicts or "App Not Installed" errors.',
  },
  {
    icon: Smartphone,
    title: '2. Enable Install Unknown Apps',
    detail:
      'Open Settings > Security and turn on "Allow from this source" for Chrome or your File Manager so Android allows the .apk / .xapk installation.',
  },
  {
    icon: HardDrive,
    title: '3. Check Storage Space & File Format (.apk / .xapk / .zip / .lua)',
    detail:
      'Keep at least 2x the package size in free storage. If you download a .zip or .xapk file, use ZArchiver or an XAPK installer first before installing.',
  },
];

export function DownloadConfirmModal({
  mod,
  onCancel,
  onConfirm,
}: DownloadConfirmModalProps) {
  const [selectedFormat, setSelectedFormat] = useState<PackageExtension | null>(null);

  useEffect(() => {
    if (!mod) {
      setSelectedFormat(null);
      return;
    }
    const { apk, xapk, primary } = getModPackages(mod);
    if (apk) {
      setSelectedFormat('.apk');
    } else if (xapk) {
      setSelectedFormat('.xapk');
    } else if (primary) {
      setSelectedFormat(getPackageExtension(primary.originalName));
    } else {
      setSelectedFormat(getModPackageExtension(mod));
    }
  }, [mod]);

  useEffect(() => {
    if (!mod) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mod, onCancel]);

  if (!mod) return null;

  const { apk, xapk, primary, extra } = getModPackages(mod);
  const activePkg =
    selectedFormat === '.apk' && apk
      ? apk
      : selectedFormat === '.xapk' && xapk
      ? xapk
      : primary || extra;
  const packageExt = activePkg
    ? getPackageExtension(activePkg.originalName)
    : getModPackageExtension(mod);
  const PackageIcon =
    packageExt === '.apk' || packageExt === '.xapk'
      ? Smartphone
      : packageExt === '.lua'
      ? FileCode2
      : FileArchive;
  const targetName = activePkg?.originalName || `${mod.title}.zip`;
  const targetSize = activePkg?.sizeFormatted || mod.size || 'Package';
  const showApkXapkSelector =
    Boolean(apk || xapk || packageExt === '.apk' || packageExt === '.xapk');
  const hasBothApkAndXapk = Boolean(apk && xapk);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Confirm download for ${mod.title}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="relative flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--nav-bg)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-500/40 bg-red-500/10 text-[var(--primary)]">
              <PackageIcon className="h-4 w-4" />
            </span>
            <div>
              <h2 className="font-display text-base font-bold leading-tight text-[var(--text-main)]">
                Pre-Download Confirmation
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Please review this notice before downloading
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close download confirmation"
            onClick={onCancel}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--surface-elevated)] hover:text-[var(--text-main)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Primary Required Alert */}
          <div className="rounded-lg border border-red-500/50 bg-red-500/10 p-3.5">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent-bright)]" />
              <div>
                <p className="font-display text-sm font-bold text-[var(--text-main)]">
                  Please Delete Game Manok Na Pula before installing .apk / .xapk
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                  Uninstall any older or original version of Manok Na Pula from your device first to prevent &quot;App Not Installed&quot; errors.
                </p>
              </div>
            </div>
          </div>

          {/* File Summary */}
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)]/60 p-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-display truncate text-sm font-bold text-[var(--text-main)]">
                  {mod.title}
                </p>
                <p className="font-mono-tabular mt-0.5 flex items-center gap-1.5 truncate text-xs text-[var(--text-muted)]">
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
                  <span className="truncate">{targetName}</span>
                </p>
              </div>
              <span className="font-mono-tabular shrink-0 text-xs font-semibold text-[var(--text-main)]">
                {targetSize}
              </span>
            </div>
            {activePkg?.sha256 && (
              <p className="font-mono-tabular mt-2 flex items-center gap-1.5 truncate border-t border-[var(--border)] pt-2 text-[11px] text-emerald-500">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">SHA-256: {activePkg.sha256}</span>
              </p>
            )}
          </div>

          {/* Select .apk or .xapk (Right above the 3 Tips) */}
          {showApkXapkSelector && (
            <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-color)]/75 p-3.5">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="font-display text-xs font-bold tracking-wide text-[var(--text-main)] uppercase">
                  Select .apk or .xapk
                </span>
                <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                  {hasBothApkAndXapk
                    ? 'Both formats ready'
                    : apk
                    ? '.apk attached'
                    : '.xapk attached'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!apk && packageExt !== '.apk'}
                  onClick={() => setSelectedFormat('.apk')}
                  className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition ${
                    !apk && packageExt !== '.apk'
                      ? 'border-[var(--border)] bg-[var(--card-bg)]/40 opacity-45 cursor-not-allowed'
                      : selectedFormat === '.apk'
                      ? 'border-[var(--primary)] bg-red-500/15 ring-1 ring-[var(--primary)]/50 cursor-pointer'
                      : 'border-[var(--border)] bg-[var(--card-bg)] hover:border-[var(--primary)] cursor-pointer'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="font-mono-tabular inline-flex items-center gap-1 text-xs font-bold text-[var(--text-main)]">
                      <Smartphone className="h-3.5 w-3.5 text-[var(--primary)]" />
                      .apk
                    </span>
                    <span className="font-mono-tabular text-[10px] font-semibold text-[var(--text-muted)]">
                      {apk ? apk.sizeFormatted : packageExt === '.apk' ? targetSize : 'N/A'}
                    </span>
                  </div>
                  <span className="font-mono-tabular mt-1 w-full truncate text-[11px] text-[var(--text-muted)]">
                    {apk ? apk.originalName : packageExt === '.apk' ? targetName : 'Not attached'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!xapk && packageExt !== '.xapk'}
                  onClick={() => setSelectedFormat('.xapk')}
                  className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition ${
                    !xapk && packageExt !== '.xapk'
                      ? 'border-[var(--border)] bg-[var(--card-bg)]/40 opacity-45 cursor-not-allowed'
                      : selectedFormat === '.xapk'
                      ? 'border-[var(--primary)] bg-red-500/15 ring-1 ring-[var(--primary)]/50 cursor-pointer'
                      : 'border-[var(--border)] bg-[var(--card-bg)] hover:border-[var(--primary)] cursor-pointer'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="font-mono-tabular inline-flex items-center gap-1 text-xs font-bold text-[var(--text-main)]">
                      <Smartphone className="h-3.5 w-3.5 text-emerald-400" />
                      .xapk
                    </span>
                    <span className="font-mono-tabular text-[10px] font-semibold text-[var(--text-muted)]">
                      {xapk ? xapk.sizeFormatted : packageExt === '.xapk' ? targetSize : 'N/A'}
                    </span>
                  </div>
                  <span className="font-mono-tabular mt-1 w-full truncate text-[11px] text-[var(--text-muted)]">
                    {xapk ? xapk.originalName : packageExt === '.xapk' ? targetName : 'Not attached'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Installation Checklist */}
          <div>
            <h3 className="font-display mb-2.5 text-xs font-bold tracking-wide text-[var(--text-muted)] uppercase">
              Installation Checklist
            </h3>
            <ul className="space-y-2.5">
              {PRE_DOWNLOAD_TIPS.map((tip, idx) => {
                const IconComp = tip.icon;
                return (
                  <li
                    key={idx}
                    className="flex items-start gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-color)]/60 p-3"
                  >
                    <IconComp className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[var(--text-main)]">{tip.title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-muted)]">
                        {tip.detail}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--nav-bg)] px-5 py-3.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-11 rounded-lg border border-[var(--border)] bg-[var(--card-bg)] px-4 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer whitespace-nowrap"
          >
            Cancel
          </button>

          {hasBothApkAndXapk ? (
            <>
              <button
                type="button"
                onClick={() => onConfirm(mod, '.apk')}
                className={`flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-4 text-xs font-bold transition cursor-pointer whitespace-nowrap sm:flex-initial ${
                  selectedFormat === '.apk'
                    ? 'bg-[var(--primary)] text-white hover:bg-[var(--primary-hover)]'
                    : 'border border-red-500/50 bg-red-950/35 text-red-200 hover:bg-[var(--primary)] hover:text-white'
                }`}
              >
                <Download className="h-4 w-4" />
                <span>Download .apk</span>
              </button>
              <button
                type="button"
                onClick={() => onConfirm(mod, '.xapk')}
                className={`flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-4 text-xs font-bold transition cursor-pointer whitespace-nowrap sm:flex-initial ${
                  selectedFormat === '.xapk'
                    ? 'bg-[var(--primary)] text-white hover:bg-[var(--primary-hover)]'
                    : 'border border-red-500/50 bg-red-950/35 text-red-200 hover:bg-[var(--primary)] hover:text-white'
                }`}
              >
                <Download className="h-4 w-4" />
                <span>Download .xapk</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onConfirm(mod, packageExt)}
              className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-[var(--primary)] px-5 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] cursor-pointer whitespace-nowrap sm:flex-initial"
            >
              <Download className="h-4 w-4" />
              <span>
                {packageExt ? `Confirm & Download ${packageExt}` : 'Confirm & Download'}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
