import { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileArchive,
  FileCode2,
  Heart,
  Info,
  Play,
  Share2,
  Smartphone,
  Star,
  Terminal,
  X,
} from 'lucide-react';
import type { ModItem, ModStatsEntry } from '../types/mod';
import { getModPackages, getPackageExtension, getYouTubeId, isSafeHttpUrl, timeAgo } from '../utils/modUtils';
import { isLocalOfflinePackage } from '../utils/offlineStore';

interface ModCardProps {
  mod: ModItem;
  stats: ModStatsEntry;
  hasLoved: boolean;
  hasRated: boolean;
  autoSlideEnabled: boolean;
  onDownload: (mod: ModItem) => void;
  onWarmDownload?: (mod: ModItem) => void;
  onOpenDetails: (mod: ModItem) => void;
  onRate: (id: number) => void;
  onLove: (id: number) => void;
  onShare: (mod: ModItem) => void;
}

export function ModCard({
  mod,
  stats,
  hasLoved,
  hasRated,
  autoSlideEnabled,
  onDownload,
  onWarmDownload,
  onOpenDetails,
  onRate,
  onLove,
  onShare,
}: ModCardProps) {
  const images =
    mod.images && mod.images.length > 0
      ? mod.images
      : mod.img
      ? [mod.img]
      : [];
  const [imgIndex, setImgIndex] = useState(0);
  const [imgFailed, setImgFailed] = useState(false);
  const [playingVideo, setPlayingVideo] = useState(false);

  const youtubeId = getYouTubeId(mod.youtubeUrl);

  useEffect(() => {
    setImgFailed(false);
  }, [imgIndex, mod.id]);

  useEffect(() => {
    if (!autoSlideEnabled || images.length <= 1 || playingVideo) return;
    const timer = window.setInterval(() => {
      setImgIndex((prev) => (prev + 1) % images.length);
    }, 3500);
    return () => window.clearInterval(timer);
  }, [autoSlideEnabled, images.length, playingVideo]);

  const currentImg = images[imgIndex];
  const { primary } = getModPackages(mod);
  const hasMediafireLink = Boolean(mod.mediafireUrl && isSafeHttpUrl(mod.mediafireUrl));
  const primaryPkg = primary;
  const packageExt = primaryPkg ? getPackageExtension(primaryPkg.originalName) : null;
  const hasPkgAndMediafire = Boolean(primaryPkg && hasMediafireLink);
  const PackageIcon =
    packageExt === '.apk'
      ? Smartphone
      : packageExt === '.lua'
      ? FileCode2
      : FileArchive;

  return (
    <article
      data-testid={`mod-card-${mod.id}`}
      className="group flex w-full flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card-bg)] transition duration-150 hover:-translate-y-0.5 hover:border-[var(--border-strong)]"
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-gradient-to-br from-[#19080c] via-[#0d0406] to-[#060304]">
        {playingVideo && youtubeId ? (
          <div className="relative h-full w-full bg-black">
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
              className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              Close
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
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center p-4 text-center">
                <Terminal className="mb-2 h-8 w-8 text-[var(--primary)]" />
                <span className="font-display text-xs font-semibold text-[var(--text-muted)]">
                  {mod.game}
                </span>
              </div>
            )}

            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/35 to-transparent" />

            <div className="pointer-events-none absolute inset-x-3 bottom-2.5 z-10 flex items-center justify-between text-[11px] font-medium text-white/90">
              <span className="font-mono-tabular truncate">
                {primaryPkg && isLocalOfflinePackage(primaryPkg.storedName)
                  ? `${(packageExt || '.apk').toUpperCase()} · Offline Pending Sync`
                  : hasPkgAndMediafire
                  ? `${(packageExt || '.apk').toUpperCase()} + MediaFire`
                  : packageExt
                  ? `${packageExt.toUpperCase()} ${packageExt === '.lua' ? 'Script' : 'Package'}`
                  : hasMediafireLink
                  ? 'Links Mediafire'
                  : mod.badge || 'Release'}
              </span>
              {images.length > 1 && (
                <span className="font-mono-tabular shrink-0 text-white/80">
                  {imgIndex + 1}/{images.length}
                </span>
              )}
            </div>

            {images.length > 1 && (
              <>
                <button
                  type="button"
                  aria-label={`Previous image for ${mod.title}`}
                  onClick={() => setImgIndex((prev) => (prev - 1 + images.length) % images.length)}
                  className="absolute top-1/2 left-2.5 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg bg-black/65 text-white backdrop-blur-xs transition hover:bg-black/90 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label={`Next image for ${mod.title}`}
                  onClick={() => setImgIndex((prev) => (prev + 1) % images.length)}
                  className="absolute top-1/2 right-2.5 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg bg-black/65 text-white backdrop-blur-xs transition hover:bg-black/90 cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </>
            )}

            {youtubeId && (
              <button
                type="button"
                aria-label={`Play showcase video for ${mod.title}`}
                onClick={() => setPlayingVideo(true)}
                className="absolute top-1/2 left-1/2 z-10 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--primary)]/90 text-white shadow-lg transition hover:scale-105 hover:bg-[var(--primary)] cursor-pointer"
              >
                <Play className="ml-0.5 h-5 w-5 fill-current" />
              </button>
            )}
          </>
        )}
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="mb-1 flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => onOpenDetails(mod)}
            className="font-display text-left text-base font-bold leading-snug text-[var(--text-main)] transition-colors hover:text-[var(--accent-bright)] cursor-pointer"
          >
            {mod.title}
          </button>
          <div className="font-mono-tabular flex shrink-0 items-center gap-2.5 text-xs font-semibold">
            <span className="flex items-center gap-1 text-amber-400">
              <Star className="h-3.5 w-3.5 fill-current" />
              {stats.ratings}
            </span>
            <span className="flex items-center gap-1 text-red-400">
              <Heart className="h-3.5 w-3.5 fill-current" />
              {stats.loves}
            </span>
          </div>
        </div>

        <div className="mb-2.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
          <span>{mod.game}</span>
          <span aria-hidden="true">·</span>
          <span>v{mod.version || '1.0'}</span>
          <span aria-hidden="true">·</span>
          <span>by {mod.author || 'Loch'}</span>
          <span aria-hidden="true">·</span>
          <span>{timeAgo(mod.id)}</span>
        </div>

        {primaryPkg && (
          <p className="font-mono-tabular mb-2.5 flex items-center gap-1.5 truncate text-xs text-emerald-400">
            <PackageIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {primaryPkg.originalName} ({
                packageExt === '.lua'
                  ? `${primaryPkg.entryCount} lines`
                  : `${primaryPkg.entryCount} files`
              })
              {hasMediafireLink ? ' + MediaFire Link' : ''}
            </span>
          </p>
        )}

        <p className="mb-4 line-clamp-2 flex-1 text-xs leading-relaxed text-[var(--text-muted)]">
          {mod.desc}
        </p>

        <div className="font-mono-tabular mb-3.5 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs text-[var(--text-muted)]">
          <span>
            <span data-testid={`mod-dl-count-${mod.id}`} className="font-semibold text-[var(--text-main)]">
              {stats.downloads}
            </span>{' '}
            downloads
          </span>
          <span className="font-medium text-[var(--text-main)]">{mod.size || '15MB'}</span>
        </div>

        <div className="flex w-full gap-2">
          <button
            type="button"
            onMouseEnter={() => !mod.disableDownload && onWarmDownload?.(mod)}
            onTouchStart={() => !mod.disableDownload && onWarmDownload?.(mod)}
            onFocus={() => !mod.disableDownload && onWarmDownload?.(mod)}
            onClick={() => onDownload(mod)}
            className={`flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition duration-150 whitespace-nowrap ${
              mod.disableDownload
                ? 'border border-red-500/40 bg-red-950/40 text-red-300 cursor-pointer hover:bg-red-900/50'
                : 'bg-[var(--primary)] text-white hover:bg-[var(--primary-hover)] cursor-pointer'
            }`}
          >
            <Download className="h-3.5 w-3.5" />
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

          <button
            type="button"
            onClick={() => onOpenDetails(mod)}
            className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-transparent px-3 py-2 text-xs font-semibold text-[var(--text-main)] transition duration-150 hover:border-[var(--primary)] cursor-pointer whitespace-nowrap"
          >
            <Info className="h-3.5 w-3.5" />
            <span>Details</span>
          </button>

          <button
            type="button"
            aria-label={`Rate ${mod.title}`}
            onClick={() => onRate(mod.id)}
            className={`relative flex min-h-10 w-10 items-center justify-center rounded-lg border transition duration-150 cursor-pointer shrink-0 ${
              hasRated
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-400'
                : 'border-[var(--border)] text-[var(--text-muted)] hover:border-amber-400 hover:text-amber-400'
            }`}
          >
            <Star className="h-4 w-4" />
          </button>

          <button
            type="button"
            aria-label={`Love ${mod.title}`}
            onClick={() => onLove(mod.id)}
            className={`relative flex min-h-10 w-10 items-center justify-center rounded-lg border transition duration-150 cursor-pointer shrink-0 ${
              hasLoved
                ? 'border-red-500/50 bg-red-500/15 text-red-400'
                : 'border-[var(--border)] text-[var(--text-muted)] hover:border-red-500 hover:text-red-400'
            }`}
          >
            <Heart className="h-4 w-4" />
          </button>

          <button
            type="button"
            aria-label={`Share ${mod.title}`}
            onClick={() => onShare(mod)}
            className="flex min-h-10 w-10 items-center justify-center rounded-lg border border-[var(--border)] text-[var(--text-muted)] transition duration-150 hover:border-[var(--primary)] hover:text-[var(--text-main)] cursor-pointer shrink-0"
          >
            <Share2 className="h-4 w-4" />
          </button>
        </div>
      </div>
    </article>
  );
}
