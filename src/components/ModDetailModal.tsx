import { useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileArchive,
  FileCode2,
  Heart,
  Play,
  Share2,
  ShieldCheck,
  Smartphone,
  Star,
  Terminal,
  X,
  Youtube,
} from 'lucide-react';
import type { ModItem, ModStatsEntry } from '../types/mod';
import { getModPackages, getPackageExtension, getYouTubeId, isSafeHttpUrl } from '../utils/modUtils';

interface ModDetailModalProps {
  mod: ModItem | null;
  stats: ModStatsEntry;
  hasLoved: boolean;
  hasRated: boolean;
  onClose: () => void;
  onDownload: (mod: ModItem) => void;
  onRate: (id: number) => void;
  onLove: (id: number) => void;
  onShare: (mod: ModItem) => void;
}

export function ModDetailModal({
  mod,
  stats,
  hasLoved,
  hasRated,
  onClose,
  onDownload,
  onRate,
  onLove,
  onShare,
}: ModDetailModalProps) {
  const [imgIndex, setImgIndex] = useState(0);
  const [imgFailed, setImgFailed] = useState(false);
  const [playingVideo, setPlayingVideo] = useState(false);

  useEffect(() => {
    setImgFailed(false);
    setImgIndex(0);
    setPlayingVideo(false);
  }, [mod?.id]);

  if (!mod) return null;

  const images =
    mod.images && mod.images.length > 0
      ? mod.images
      : mod.img
      ? [mod.img]
      : [];
  const youtubeId = getYouTubeId(mod.youtubeUrl);
  const currentImg = images.length > 0 ? images[imgIndex % images.length] : '';
  const { all: attachedPackages } = getModPackages(mod);
  const primaryPkg = attachedPackages[0] || null;
  const packageExt = primaryPkg ? getPackageExtension(primaryPkg.originalName) : null;
  const mediafireLink =
    mod.mediafireUrl && isSafeHttpUrl(mod.mediafireUrl) ? mod.mediafireUrl.trim() : '';
  const hasPkgAndMediafire = Boolean(primaryPkg && mediafireLink);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mod.title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] shadow-2xl">
        <button
          type="button"
          aria-label="Close mod details"
          onClick={onClose}
          className="absolute top-3 right-3 z-30 flex h-9 w-9 items-center justify-center rounded-lg bg-black/75 text-white transition hover:bg-[var(--primary)] cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="grid grid-cols-1 md:grid-cols-[1.1fr_1fr]">
          {/* Left Media & Package Signature Column */}
          <div className="flex flex-col border-b border-[var(--border)] md:border-r md:border-b-0">
            <div className="relative aspect-[16/10] w-full bg-[#060304]">
              {playingVideo && youtubeId ? (
                <div className="relative h-full w-full">
                  <iframe
                    src={`https://www.youtube.com/embed/${youtubeId}?autoplay=1&rel=0`}
                    title={mod.title}
                    allow="autoplay; encrypted-media"
                    allowFullScreen
                    className="h-full w-full border-0"
                  />
                  <button
                    type="button"
                    onClick={() => setPlayingVideo(false)}
                    className="absolute top-3 left-3 z-20 flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                    Close Video
                  </button>
                </div>
              ) : (
                <>
                  {currentImg && !imgFailed ? (
                    <img
                      src={currentImg}
                      alt={mod.title}
                      referrerPolicy="no-referrer"
                      onError={() => setImgFailed(true)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#19080c] to-[#060304] p-4">
                      <Terminal className="mb-2 h-9 w-9 text-[var(--primary)]" />
                      <span className="font-display text-sm text-[var(--text-muted)]">
                        {mod.game}
                      </span>
                    </div>
                  )}

                  {images.length > 1 && (
                    <>
                      <button
                        type="button"
                        aria-label="Previous preview image"
                        onClick={() => {
                          setImgFailed(false);
                          setImgIndex((p) => (p - 1 + images.length) % images.length);
                        }}
                        className="absolute top-1/2 left-3 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg bg-black/70 text-white cursor-pointer"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Next preview image"
                        onClick={() => {
                          setImgFailed(false);
                          setImgIndex((p) => (p + 1) % images.length);
                        }}
                        className="absolute top-1/2 right-3 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg bg-black/70 text-white cursor-pointer"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                      <span className="font-mono-tabular absolute right-3 bottom-3 rounded bg-black/75 px-2 py-0.5 text-[11px] font-semibold text-white">
                        {(imgIndex % images.length) + 1}/{images.length}
                      </span>
                    </>
                  )}
                  {youtubeId && (
                    <button
                      type="button"
                      aria-label="Watch video preview"
                      onClick={() => setPlayingVideo(true)}
                      className="absolute top-1/2 left-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--primary)]/90 text-white shadow-lg cursor-pointer"
                    >
                      <Play className="ml-0.5 h-6 w-6 fill-current" />
                    </button>
                  )}
                </>
              )}
            </div>

            {(attachedPackages.length > 0 || mediafireLink) && (
              <div className="divide-y divide-[var(--border)] border-t border-[var(--border)] bg-[var(--surface-elevated)]/60">
                {attachedPackages.map((pkg, idx) => {
                  const ext = getPackageExtension(pkg.originalName);
                  const PkgIcon =
                    ext === '.apk'
                      ? Smartphone
                      : ext === '.lua'
                      ? FileCode2
                      : FileArchive;
                  return (
                    <div key={`${pkg.storedName}-${idx}`} className="space-y-1.5 p-4">
                      <div className="font-mono-tabular flex items-center justify-between gap-2 text-xs font-bold text-emerald-400">
                        <span className="flex items-center gap-1.5 truncate">
                          <PkgIcon className="h-4 w-4 shrink-0" />
                          <span className="truncate">{pkg.originalName}</span>
                        </span>
                        <span className="shrink-0">
                          {pkg.sizeFormatted} ·{' '}
                          {ext === '.lua' ? `${pkg.entryCount} lines` : `${pkg.entryCount} files`}
                        </span>
                      </div>
                      {pkg.entriesPreview.length > 0 && (
                        <p className="font-mono-tabular truncate text-[11px] text-[var(--text-muted)]">
                          Contains: {pkg.entriesPreview.join(', ')}
                        </p>
                      )}
                      {pkg.sha256 && (
                        <p className="font-mono-tabular flex items-center gap-1.5 truncate text-[11px] text-[var(--text-muted)]">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                          <span className="truncate">SHA-256: {pkg.sha256}</span>
                        </p>
                      )}
                    </div>
                  );
                })}
                {mediafireLink && (
                  <div className="space-y-1 p-4">
                    <div className="font-mono-tabular flex items-center justify-between gap-2 text-xs font-bold text-sky-400">
                      <span className="flex items-center gap-1.5">
                        <ExternalLink className="h-4 w-4 shrink-0" />
                        <span>Links Mediafire</span>
                      </span>
                      <span className="text-[11px] font-semibold">Mirror Ready</span>
                    </div>
                    <p className="font-mono-tabular truncate text-[11px] text-[var(--text-muted)]">
                      {mediafireLink}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Contiguous Download Module */}
          <div className="flex flex-col p-5">
            <h2 className="font-display mb-1.5 pr-8 text-xl font-bold leading-snug text-balance">
              {mod.title}
            </h2>

            <p className="mb-4 text-xs text-[var(--text-muted)]">
              by {mod.author || 'Loch'}
              <span aria-hidden="true" className="mx-2">
                ·
              </span>
              {mod.game}
              <span aria-hidden="true" className="mx-2">
                ·
              </span>
              Version {mod.version || '1.0'}
            </p>

            <div className="font-mono-tabular mb-4 grid grid-cols-4 border-y border-[var(--border)] py-3 text-center">
              <div>
                <p className="text-sm font-bold">{stats.downloads}</p>
                <p className="text-[11px] text-[var(--text-muted)]">Downloads</p>
              </div>
              <div>
                <p className="text-sm font-bold">{stats.ratings}</p>
                <p className="text-[11px] text-[var(--text-muted)]">Ratings</p>
              </div>
              <div>
                <p className="text-sm font-bold">{stats.loves}</p>
                <p className="text-[11px] text-[var(--text-muted)]">Loves</p>
              </div>
              <div>
                <p className="text-sm font-bold">{mod.size || '15MB'}</p>
                <p className="text-[11px] text-[var(--text-muted)]">Size</p>
              </div>
            </div>

            <p className="mb-4 text-sm leading-relaxed text-[var(--text-muted)]">{mod.desc}</p>

            <ul className="mb-6 flex-1 space-y-2">
              {(mod.features && mod.features.length > 0
                ? mod.features
                : ['Verified package ready to download']
              ).map((feat, idx) => (
                <li key={idx} className="flex items-start gap-2 text-xs">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  <span>{feat}</span>
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                onClick={() => onDownload(mod)}
                className={`flex min-h-11 min-w-36 flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-bold transition whitespace-nowrap ${
                  mod.disableDownload
                    ? 'border border-red-500/40 bg-red-950/40 text-red-300 cursor-pointer hover:bg-red-900/50'
                    : 'bg-[var(--primary)] text-white hover:bg-[var(--primary-hover)] cursor-pointer'
                }`}
              >
                <Download className="h-4 w-4" />
                <span>
                  {mod.disableDownload
                    ? 'Download Disabled'
                    : hasPkgAndMediafire
                    ? `Download ${packageExt || '.apk'} / MediaFire`
                    : packageExt
                    ? `Download ${packageExt}`
                    : 'Download'}
                </span>
              </button>

              {youtubeId && (
                <button
                  type="button"
                  aria-label="Watch YouTube showcase"
                  onClick={() => setPlayingVideo(true)}
                  className="flex min-h-11 w-11 items-center justify-center rounded-lg border border-red-500/40 bg-red-950/30 text-red-400 cursor-pointer"
                >
                  <Youtube className="h-4 w-4" />
                </button>
              )}

              <button
                type="button"
                aria-label={`Rate ${mod.title}`}
                onClick={() => onRate(mod.id)}
                className={`flex min-h-11 w-11 items-center justify-center rounded-lg border cursor-pointer ${
                  hasRated
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-400'
                    : 'border-[var(--border)] text-[var(--text-muted)] hover:border-amber-400'
                }`}
              >
                <Star className="h-4 w-4" />
              </button>

              <button
                type="button"
                aria-label={`Love ${mod.title}`}
                onClick={() => onLove(mod.id)}
                className={`flex min-h-11 w-11 items-center justify-center rounded-lg border cursor-pointer ${
                  hasLoved
                    ? 'border-red-500/50 bg-red-500/15 text-red-400'
                    : 'border-[var(--border)] text-[var(--text-muted)] hover:border-red-500'
                }`}
              >
                <Heart className="h-4 w-4" />
              </button>

              <button
                type="button"
                aria-label={`Share ${mod.title}`}
                onClick={() => onShare(mod)}
                className="flex min-h-11 w-11 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--primary)] hover:text-[var(--text-main)] cursor-pointer"
              >
                <Share2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
