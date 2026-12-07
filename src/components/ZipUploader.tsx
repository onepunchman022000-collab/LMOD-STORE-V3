import { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileArchive,
  FileCode2,
  Gauge,
  HardDrive,
  ShieldCheck,
  Smartphone,
  Trash2,
  UploadCloud,
  WifiOff,
  X,
} from 'lucide-react';
import type { ZipPackageMeta } from '../types/mod';
import { uploadZipWithProgress } from '../services/api';
import type { ZipUploadProgress } from '../services/api';
import {
  MAX_ZIP_UPLOAD_BYTES,
  formatEta,
  formatFileSize,
  formatUploadSpeed,
  getPackageExtension,
  getPackageMimeType,
  isZipMagicBytes,
  normalizePackageFilename,
} from '../utils/modUtils';
import {
  deleteLocalPackageBlob,
  isLocalOfflinePackage,
  saveLocalPackageBlob,
} from '../utils/offlineStore';

interface ZipUploaderProps {
  token: string;
  value: ZipPackageMeta | null;
  onChange: (zipFile: ZipPackageMeta | null) => void;
  isEditingExisting?: boolean;
  autoUpdating?: boolean;
  forceOnlineMode?: boolean;
  onUploadingChange?: (uploading: boolean) => void;
  acceptExtensions?: Array<'.zip' | '.apk' | '.xapk' | '.lua'>;
  customPromptTitle?: string;
  customPromptSubtitle?: string;
  customButtonLabel?: string;
  hideModeBar?: boolean;
  localOnly?: boolean;
  onLocalOnlyChange?: (val: boolean) => void;
  forceLocalMode?: boolean;
}

export function ZipUploader({
  token,
  value,
  onChange,
  isEditingExisting = false,
  autoUpdating = false,
  forceOnlineMode = false,
  onUploadingChange,
  acceptExtensions = ['.zip', '.apk', '.xapk', '.lua'],
  customPromptTitle,
  customPromptSubtitle,
  customButtonLabel,
  hideModeBar = false,
  localOnly,
  onLocalOnlyChange,
  forceLocalMode = false,
}: ZipUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [localOnlyState, setLocalOnlyState] = useState<boolean>(false);
  const isLocal = localOnly !== undefined ? localOnly : localOnlyState;
  const effectiveLocalOnly = forceOnlineMode ? false : (forceLocalMode || isLocal);
  const [activeFileName, setActiveFileName] = useState('');

  function setUploadingState(next: boolean) {
    setUploading(next);
    onUploadingChange?.(next);
  }
  const [progressInfo, setProgressInfo] = useState<ZipUploadProgress>({
    percent: 0,
    loadedBytes: 0,
    totalBytes: 0,
    speedBps: 0,
    etaSec: 0,
    stage: 'uploading',
  });
  const [error, setError] = useState<string | null>(null);

  async function saveLocallyWithoutInternet(file: File): Promise<boolean> {
    try {
      const start = performance.now();
      const meta = await saveLocalPackageBlob(file, (pct) => {
        const elapsed = Math.max(0.01, (performance.now() - start) / 1000);
        const loaded = Math.round((file.size * pct) / 100);
        setProgressInfo({
          percent: pct,
          loadedBytes: loaded,
          totalBytes: file.size,
          speedBps: loaded / elapsed,
          etaSec: 0,
          stage: pct >= 95 ? 'finalizing' : 'uploading',
        });
      });
      onChange(meta);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to store file on device.');
      return false;
    }
  }

  async function handleFile(file: File) {
    setError(null);

    const normalizedName = normalizePackageFilename(file.name) || file.name;
    const normalizedExt = getPackageExtension(normalizedName);
    const expectedMime = getPackageMimeType(normalizedExt);
    const needsBinaryMimeFix =
      normalizedExt === '.xapk'
        ? file.type !== expectedMime
        : normalizedExt !== '.lua' && (!file.type || file.type.startsWith('text/'));
    const cleanFile =
      normalizedName !== file.name || needsBinaryMimeFix
        ? new File([file], normalizedName, { type: expectedMime })
        : file;

    const lowerName = cleanFile.name.toLowerCase();
    const isZip = lowerName.endsWith('.zip');
    const isApk = lowerName.endsWith('.apk');
    const isXapk = lowerName.endsWith('.xapk');
    const isLua = lowerName.endsWith('.lua');
    const detectedExt = isXapk ? '.xapk' : isApk ? '.apk' : isLua ? '.lua' : isZip ? '.zip' : null;

    if (!detectedExt || !acceptExtensions.includes(detectedExt)) {
      const allowedLabel = acceptExtensions.join(', ');
      setError(`Please select a valid ${allowedLabel} file.`);
      return;
    }

    if (cleanFile.size > MAX_ZIP_UPLOAD_BYTES) {
      setError('File exceeds the 1000 GB maximum file size (Unlimited).');
      return;
    }

    const minBytes = isLua ? 1 : 22;
    if (cleanFile.size < minBytes) {
      setError(isLua ? 'Lua script file is empty.' : 'Package file is too small or corrupted.');
      return;
    }

    if (isZip || isApk || isXapk) {
      try {
        const headerBuffer = await cleanFile.slice(0, 4).arrayBuffer();
        const headerBytes = new Uint8Array(headerBuffer);
        if (!isZipMagicBytes(headerBytes)) {
          setError(
            isXapk
              ? 'Invalid file header. Only genuine .xapk packages are accepted.'
              : isApk
              ? 'Invalid file header. Only genuine .apk packages are accepted.'
              : 'Invalid file header. Only genuine .zip archives are accepted.'
          );
          return;
        }
      } catch {
        setError('Could not read the selected file.');
        return;
      }
    }

    const useOfflineMode =
      effectiveLocalOnly ||
      (!forceOnlineMode && typeof navigator !== 'undefined' && navigator.onLine === false);

    setActiveFileName(cleanFile.name);
    setUploadingState(true);
    setProgressInfo({
      percent: 0,
      loadedBytes: 0,
      totalBytes: cleanFile.size,
      speedBps: 0,
      etaSec: 0,
      stage: 'uploading',
    });

    if (useOfflineMode) {
      await saveLocallyWithoutInternet(cleanFile);
      setUploadingState(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const res = await uploadZipWithProgress(
      token,
      cleanFile,
      (info) => {
        setProgressInfo(info);
      },
      { signal: controller.signal, filename: cleanFile.name }
    );

    if (abortRef.current === controller) {
      abortRef.current = null;
    }

    if (res.aborted) {
      setUploadingState(false);
      setError('Upload cancelled.');
      return;
    }

    // Automatic no-internet fallback ONLY when device is actually offline and not editing an online mod
    const isDeviceOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if ((!res.ok || !res.zipFile) && isDeviceOffline && !forceOnlineMode) {
      await saveLocallyWithoutInternet(cleanFile);
      setUploadingState(false);
      return;
    }

    setUploadingState(false);

    if (!res.ok || !res.zipFile) {
      setError(res.error || 'Failed to upload package file to server.');
      return;
    }

    onChange(res.zipFile);
  }

  function handleCancelUpload() {
    abortRef.current?.abort();
  }

  const activeExt = getPackageExtension(activeFileName || value?.originalName);
  const stageLabel =
    progressInfo.stage === 'hashing'
      ? 'Verifying SHA-256 & header...'
      : progressInfo.stage === 'finalizing'
      ? isEditingExisting
        ? `Applying ${activeExt} to mod...`
        : `Finalizing ${activeExt} package...`
      : effectiveLocalOnly || (!forceOnlineMode && typeof navigator !== 'undefined' && !navigator.onLine)
      ? 'Saving locally (No Internet)...'
      : 'Turbo binary upload...';

  const uploadedExt = getPackageExtension(value?.originalName);
  const UploadedIcon =
    uploadedExt === '.apk' || uploadedExt === '.xapk'
      ? Smartphone
      : uploadedExt === '.lua'
      ? FileCode2
      : FileArchive;
  const isStoredOffline = isLocalOfflinePackage(value?.storedName);

  const acceptAttr = [
    ...acceptExtensions,
    ...(acceptExtensions.includes('.zip') ? ['application/zip'] : []),
    ...(acceptExtensions.includes('.apk') ? ['application/vnd.android.package-archive'] : []),
    ...(acceptExtensions.includes('.xapk') ? ['application/octet-stream'] : ['application/octet-stream']),
    ...(acceptExtensions.includes('.lua') ? ['text/plain', 'text/x-lua'] : []),
  ].join(',');

  return (
    <div className="space-y-2.5">
      {!hideModeBar && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2">
          <div className="flex items-center gap-2 text-xs">
            {effectiveLocalOnly ? (
              <WifiOff className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <HardDrive className="h-3.5 w-3.5 text-[var(--primary)]" />
            )}
            <span className="font-medium text-[var(--text-main)]">
              {effectiveLocalOnly
                ? 'Local Offline Only (This Device)'
                : isEditingExisting
                ? 'Online Server Upload (Updates Mod Immediately)'
                : 'Online Server Upload (Use Internet)'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              if (!forceOnlineMode) {
                const next = !isLocal;
                if (localOnly === undefined) {
                  setLocalOnlyState(next);
                }
                onLocalOnlyChange?.(next);
              }
            }}
            disabled={uploading || forceOnlineMode}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-bold transition whitespace-nowrap ${
              forceOnlineMode
                ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300 opacity-85 cursor-not-allowed'
                : effectiveLocalOnly
                ? 'border-amber-500/50 bg-amber-950/40 text-amber-300 cursor-pointer'
                : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300 hover:border-[var(--primary)] cursor-pointer'
            }`}
          >
            <WifiOff className="h-3 w-3" />
            <span>{effectiveLocalOnly ? 'Offline Only: ON' : 'Use Internet: ON'}</span>
          </button>
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept={acceptAttr}
        aria-label={`Upload ${acceptExtensions.join(', ')} package file`}
        data-testid="zip-file-input"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFile(f);
          e.target.value = '';
        }}
      />

      {value && !uploading ? (
        <div
          data-testid="uploaded-zip-card"
          className="rounded-lg border border-emerald-500/40 bg-emerald-950/20 p-3.5"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                <UploadedIcon className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <p className="font-mono-tabular truncate text-sm font-bold text-[var(--text-main)]">
                    {value.originalName}
                  </p>
                  {autoUpdating && (
                    <span className="font-mono-tabular rounded border border-amber-500/40 bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                      Syncing to mod...
                    </span>
                  )}
                </div>
                <p className="font-mono-tabular mt-0.5 text-xs text-[var(--text-muted)]">
                  {value.sizeFormatted} ({value.sizeBytes.toLocaleString()} bytes) ·{' '}
                  {uploadedExt === '.lua'
                    ? `${value.entryCount} ${value.entryCount === 1 ? 'line' : 'lines'} in script`
                    : `${value.entryCount} ${value.entryCount === 1 ? 'file' : 'files'} inside ${uploadedExt}`}
                  {isStoredOffline ? ' · Saved Locally (No Internet)' : ''}
                </p>
                {value.sha256 && (
                  <p className="font-mono-tabular mt-1 flex items-center gap-1.5 truncate text-[11px] text-emerald-400/90">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">SHA-256: {value.sha256}</span>
                  </p>
                )}
                {value.entriesPreview.length > 0 && (
                  <p className="font-mono-tabular mt-1 truncate text-[11px] text-[var(--text-muted)]">
                    {value.entriesPreview.slice(0, 4).join(' · ')}
                    {value.entryCount > 4 && uploadedExt !== '.lua'
                      ? ` · +${value.entryCount - 4} more`
                      : ''}
                  </p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                disabled={uploading}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-color)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer whitespace-nowrap"
              >
                Replace
              </button>
              <button
                type="button"
                aria-label={`Remove uploaded ${uploadedExt}`}
                onClick={() => {
                  if (isStoredOffline) {
                    void deleteLocalPackageBlob(value.storedName);
                  }
                  onChange(null);
                }}
                disabled={uploading}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-400 transition hover:bg-red-600 hover:text-white cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleFile(f);
          }}
          className={`rounded-lg border border-dashed p-5 text-center transition ${
            dragging
              ? 'border-[var(--primary)] bg-red-950/25 shadow-[0_0_24px_rgba(220,38,38,0.18)]'
              : 'border-[var(--border-strong)] bg-[var(--bg-color)]'
          }`}
        >
          {uploading ? (
            <div className="mx-auto max-w-md space-y-3 text-left">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Gauge className="h-4 w-4 shrink-0 text-[var(--primary)]" />
                  <span className="truncate text-xs font-bold text-[var(--text-main)]">
                    {activeFileName || 'package.zip'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleCancelUpload}
                  aria-label="Cancel upload"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-red-500/40 bg-red-950/40 px-2 py-1 text-[11px] font-semibold text-red-300 transition hover:bg-red-600 hover:text-white cursor-pointer"
                >
                  <X className="h-3 w-3" />
                  Cancel
                </button>
              </div>

              <div className="flex items-center justify-between font-mono-tabular text-xs">
                <span className="text-[var(--text-muted)]">{stageLabel}</span>
                <span className="font-bold text-red-400">{progressInfo.percent}%</span>
              </div>

              <div className="h-2.5 w-full overflow-hidden rounded-full border border-[var(--border)] bg-black/50">
                <div
                  className="h-full w-full origin-left rounded-full bg-gradient-to-r from-red-800 via-red-600 to-rose-400 transition-transform duration-150 ease-out"
                  style={{
                    transform: `scaleX(${Math.max(0.02, Math.min(1, progressInfo.percent / 100))})`,
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                <span>
                  {formatFileSize(progressInfo.loadedBytes)} /{' '}
                  {formatFileSize(progressInfo.totalBytes)}
                </span>
                <span>
                  {progressInfo.speedBps > 0
                    ? `${formatUploadSpeed(progressInfo.speedBps)}${
                        progressInfo.etaSec > 0
                          ? ` · ETA ${formatEta(progressInfo.etaSec)}`
                          : ''
                      }`
                    : 'Streaming...'}
                </span>
              </div>
            </div>
          ) : (
            <>
              <UploadCloud className="mx-auto mb-2 h-8 w-8 text-[var(--primary)]" />
              <p className="text-sm font-semibold">
                {customPromptTitle ||
                  (isEditingExisting
                    ? 'Upload new .zip, .apk, .xapk, or .lua to update this mod immediately'
                    : 'Drop a .zip, .apk, .xapk, or .lua file here')}
              </p>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                {customPromptSubtitle ||
                  (effectiveLocalOnly
                    ? 'Offline device storage only (not visible to internet visitors) · Up to 1000 GB (Unlimited)'
                    : isEditingExisting
                    ? 'Online server upload · Saves into this mod automatically right after upload'
                    : 'Online server upload via internet · Verified .zip, .apk, .xapk & .lua up to 1000 GB (Unlimited)')}
              </p>

              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] cursor-pointer whitespace-nowrap"
              >
                <FileArchive className="h-3.5 w-3.5" />
                {customButtonLabel || 'Choose .zip / .apk / .xapk / .lua'}
              </button>
            </>
          )}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-400"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
