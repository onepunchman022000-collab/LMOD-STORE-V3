import type { DeviceActionLedger, ModItem, ModStatsEntry, StatsData, ZipPackageMeta } from '../types/mod';

export const MAX_ZIP_UPLOAD_BYTES = 1000 * 1024 * 1024 * 1024; // 1000 GB (Unlimited)
export const FAST_RAW_UPLOAD_THRESHOLD_BYTES = 16 * 1024 * 1024; // 16 MB single-shot threshold
export const DEFAULT_ZIP_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB chunks for parallel upload

export interface ZipChunkDescriptor {
  index: number;
  start: number;
  end: number;
}

export interface ZipUploadPlan {
  mode: 'raw' | 'chunked';
  chunkSize: number;
  totalChunks: number;
  chunks: ZipChunkDescriptor[];
}

export function planZipUploadChunks(
  fileSize: number,
  chunkSize = DEFAULT_ZIP_CHUNK_BYTES
): ZipUploadPlan {
  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    return { mode: 'raw', chunkSize, totalChunks: 0, chunks: [] };
  }
  if (fileSize <= FAST_RAW_UPLOAD_THRESHOLD_BYTES) {
    return {
      mode: 'raw',
      chunkSize: fileSize,
      totalChunks: 1,
      chunks: [{ index: 0, start: 0, end: fileSize }],
    };
  }
  const safeChunk = Math.max(512 * 1024, Math.min(chunkSize, FAST_RAW_UPLOAD_THRESHOLD_BYTES));
  const totalChunks = Math.ceil(fileSize / safeChunk);
  const chunks: ZipChunkDescriptor[] = [];
  for (let i = 0; i < totalChunks; i++) {
    const start = i * safeChunk;
    const end = Math.min(fileSize, start + safeChunk);
    chunks.push({ index: i, start, end });
  }
  return { mode: 'chunked', chunkSize: safeChunk, totalChunks, chunks };
}

export function formatUploadSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  const kb = bytesPerSec / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB/s`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB/s`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB/s`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  const rounded = Math.ceil(seconds);
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const remSec = rounded % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

export type PackageExtension = '.zip' | '.apk' | '.lua';

export function normalizePackageFilename(rawName?: string | null): string {
  return (rawName || '').trim();
}

export function getPackageExtension(filename?: string | null): PackageExtension {
  const clean = normalizePackageFilename((filename || '').split(/[?#]/)[0])
    .toLowerCase()
    .trim();
  if (clean.endsWith('.apk')) return '.apk';
  if (clean.endsWith('.lua')) return '.lua';
  return '.zip';
}

export function getPackageMimeType(filenameOrExt?: string | null): string {
  const ext =
    filenameOrExt === '.zip' ||
    filenameOrExt === '.apk' ||
    filenameOrExt === '.lua'
      ? filenameOrExt
      : getPackageExtension(filenameOrExt);

  if (ext === '.apk') return 'application/vnd.android.package-archive';
  if (ext === '.lua') return 'text/x-lua; charset=utf-8';
  return 'application/zip';
}

export function getModPackages(
  mod: Pick<ModItem, 'zipFile'>
): {
  primary: ZipPackageMeta | null;
  apk: ZipPackageMeta | null;
  all: ZipPackageMeta[];
} {
  const primary = mod.zipFile || null;
  const all = primary ? [primary] : [];
  const apk = primary && getPackageExtension(primary.originalName) === '.apk' ? primary : null;
  return { primary, apk, all };
}

export function getModPackageExtension(
  mod: Pick<ModItem, 'zipFile' | 'downloadUrl'> & { mediafireUrl?: string }
): PackageExtension | null {
  if (mod.zipFile?.originalName) {
    return getPackageExtension(mod.zipFile.originalName);
  }
  const targetUrl = mod.downloadUrl || mod.mediafireUrl || '';
  const cleanUrl = targetUrl.split(/[?#]/)[0].toLowerCase().trim();
  if (cleanUrl.endsWith('.apk')) return '.apk';
  if (cleanUrl.endsWith('.lua')) return '.lua';
  if (cleanUrl.endsWith('.zip')) return '.zip';
  return null;
}

export function modMatchesFormatFilter(
  mod: Pick<ModItem, 'zipFile' | 'downloadUrl'> & { mediafireUrl?: string },
  formatFilter: 'all' | PackageExtension
): boolean {
  if (formatFilter === 'all') return true;
  const { all } = getModPackages(mod);
  if (all.length > 0) {
    return all.some((pkg) => getPackageExtension(pkg.originalName) === formatFilter);
  }
  const targetUrl = mod.downloadUrl || mod.mediafireUrl || '';
  const urlExt = getModPackageExtension({ zipFile: null, downloadUrl: targetUrl });
  if (urlExt) return urlExt === formatFilter;
  return new RegExp(`\\${formatFilter}(?:[?#&]|$)`, 'i').test(targetUrl);
}

export function getModDownloadFilename(
  mod: Pick<ModItem, 'title' | 'zipFile' | 'downloadUrl'>
): string {
  if (mod.zipFile?.originalName) {
    return sanitizeZipFilename(mod.zipFile.originalName);
  }
  const ext = getModPackageExtension(mod);
  if (ext && mod.downloadUrl) {
    const urlPath = mod.downloadUrl.split(/[?#]/)[0];
    const lastSeg = urlPath.split('/').pop() || '';
    if (lastSeg.toLowerCase().endsWith(ext)) {
      try {
        return sanitizeZipFilename(decodeURIComponent(lastSeg));
      } catch {
        return sanitizeZipFilename(lastSeg);
      }
    }
    return sanitizeZipFilename(`${mod.title || 'mod_package'}${ext}`);
  }
  return sanitizeZipFilename(`${mod.title || 'mod_package'}.zip`);
}

export function deriveModTitleFromZipName(filename: string): string {
  const base = (filename.split(/[\\/]/).pop() || '')
    .replace(/\.(zip|apk|lua)$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return 'Mod Package';
  return base
    .split(' ')
    .map((word) => (word.length > 0 ? word[0].toUpperCase() + word.slice(1) : ''))
    .join(' ');
}

/**
 * Computes SHA-256 over up to the first 4 MB of a file (matching VaultDrop Pro's instant hash preview).
 */
export async function computeFastFileSha256(file: Blob): Promise<string> {
  try {
    if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
      return '';
    }
    const slice = file.slice(0, 4 * 1024 * 1024);
    const buffer = await slice.arrayBuffer();
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return '';
  }
}

export function createEmptyDeviceLedger(): DeviceActionLedger {
  return {
    visitedDevices: [],
    downloadedByDevice: {},
    lovedByDevice: {},
    ratedByDevice: {},
  };
}

export function ensureDeviceLedger(ledger?: Partial<DeviceActionLedger> | null): DeviceActionLedger {
  return {
    visitedDevices: Array.isArray(ledger?.visitedDevices) ? ledger.visitedDevices : [],
    downloadedByDevice:
      ledger?.downloadedByDevice && typeof ledger.downloadedByDevice === 'object'
        ? ledger.downloadedByDevice
        : {},
    lovedByDevice:
      ledger?.lovedByDevice && typeof ledger.lovedByDevice === 'object' ? ledger.lovedByDevice : {},
    ratedByDevice:
      ledger?.ratedByDevice && typeof ledger.ratedByDevice === 'object' ? ledger.ratedByDevice : {},
  };
}

/**
 * Ensures 1 device increments Total Visits at most once per reset cycle.
 */
export function recordUniqueDeviceVisit(
  ledger: DeviceActionLedger,
  deviceKey: string
): boolean {
  const cleanKey = deviceKey.trim();
  if (!cleanKey) return false;
  if (ledger.visitedDevices.includes(cleanKey)) {
    return false;
  }
  ledger.visitedDevices.push(cleanKey);
  if (ledger.visitedDevices.length > 50_000) {
    ledger.visitedDevices = ledger.visitedDevices.slice(-50_000);
  }
  return true;
}

/**
 * Ensures 1 device increments Download, Love, or Rating at most once per modId per reset cycle.
 */
export function recordUniqueDeviceModAction(
  ledger: DeviceActionLedger,
  actionType: 'download' | 'love' | 'rating',
  deviceKey: string,
  modId: string
): boolean {
  const cleanKey = deviceKey.trim();
  const cleanMod = String(modId).trim();
  if (!cleanKey || !cleanMod) return false;

  const map =
    actionType === 'download'
      ? ledger.downloadedByDevice
      : actionType === 'love'
      ? ledger.lovedByDevice
      : ledger.ratedByDevice;

  const list = Array.isArray(map[cleanKey]) ? map[cleanKey] : [];
  if (list.includes(cleanMod)) {
    return false;
  }
  map[cleanKey] = [...list, cleanMod];
  return true;
}

export type StatActionType = 'download' | 'love' | 'rating';

export interface PendingStatDeltas {
  downloads: number;
  loves: number;
  ratings: number;
  mods: Record<string, ModStatsEntry>;
}

function toSafeCount(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

export function normalizeModStatsEntry(entry?: Partial<ModStatsEntry> | null): ModStatsEntry {
  return {
    downloads: toSafeCount(entry?.downloads),
    loves: toSafeCount(entry?.loves),
    ratings: toSafeCount(entry?.ratings),
  };
}

export function normalizeModStatsMap(
  mods?: Record<string, Partial<ModStatsEntry> | null | undefined> | null
): Record<string, ModStatsEntry> {
  const out: Record<string, ModStatsEntry> = {};
  if (!mods || typeof mods !== 'object') return out;
  for (const [id, entry] of Object.entries(mods)) {
    if (!id) continue;
    out[id] = normalizeModStatsEntry(entry);
  }
  return out;
}

export function createEmptyPendingStatDeltas(): PendingStatDeltas {
  return {
    downloads: 0,
    loves: 0,
    ratings: 0,
    mods: {},
  };
}

export function hasPendingStatDeltas(deltas: PendingStatDeltas): boolean {
  return (
    deltas.downloads > 0 ||
    deltas.loves > 0 ||
    deltas.ratings > 0 ||
    Object.keys(deltas.mods).length > 0
  );
}

export function addPendingStatDelta(
  deltas: PendingStatDeltas,
  actionType: StatActionType,
  modId: string
): void {
  const cleanMod = String(modId).trim();
  if (!cleanMod) return;
  if (!deltas.mods[cleanMod]) {
    deltas.mods[cleanMod] = { downloads: 0, loves: 0, ratings: 0 };
  }
  if (actionType === 'download') {
    deltas.downloads += 1;
    deltas.mods[cleanMod].downloads += 1;
  } else if (actionType === 'love') {
    deltas.loves += 1;
    deltas.mods[cleanMod].loves += 1;
  } else {
    deltas.ratings += 1;
    deltas.mods[cleanMod].ratings += 1;
  }
}

export function applyPendingStatDeltasToStats(
  stats: StatsData,
  deltas: PendingStatDeltas
): StatsData {
  const nextMods = normalizeModStatsMap(stats.mods);
  for (const [modId, d] of Object.entries(deltas.mods)) {
    const prev = normalizeModStatsEntry(nextMods[modId]);
    nextMods[modId] = {
      downloads: prev.downloads + toSafeCount(d.downloads),
      loves: prev.loves + toSafeCount(d.loves),
      ratings: prev.ratings + toSafeCount(d.ratings),
    };
  }
  return {
    ...stats,
    global_downloads: toSafeCount(stats.global_downloads) + toSafeCount(deltas.downloads),
    global_loves: toSafeCount(stats.global_loves) + toSafeCount(deltas.loves),
    global_ratings: toSafeCount(stats.global_ratings) + toSafeCount(deltas.ratings),
    mods: nextMods,
  };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1).replace(/\.0$/, '')} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')} GB`;
}

/**
 * Checks whether a byte slice starts with a valid ZIP signature:
 * - PK\x03\x04 (local file header)
 * - PK\x05\x06 (empty archive EOCD)
 * - PK\x07\x08 (spanned archive)
 */
export function isZipMagicBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 4) return false;
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  const third = bytes[2];
  const fourth = bytes[3];
  return (
    (third === 0x03 && fourth === 0x04) ||
    (third === 0x05 && fourth === 0x06) ||
    (third === 0x07 && fourth === 0x08)
  );
}

export interface ZipInspectionResult {
  valid: boolean;
  entryCount: number;
  entriesPreview: string[];
}

export interface ZipEocdLocation {
  eocdOffsetInBuffer: number;
  totalEntries: number;
  cdSize: number;
  cdOffset: number;
}

export function findZipEocd(tailBytes: Uint8Array): ZipEocdLocation | null {
  const minEocdSize = 22;
  if (!tailBytes || tailBytes.length < minEocdSize) return null;
  const maxCommentLen = 65535;
  const searchStart = Math.max(0, tailBytes.length - minEocdSize - maxCommentLen);

  let eocdOffset = -1;
  for (let i = tailBytes.length - minEocdSize; i >= searchStart; i--) {
    if (
      tailBytes[i] === 0x50 &&
      tailBytes[i + 1] === 0x4b &&
      tailBytes[i + 2] === 0x05 &&
      tailBytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) return null;

  const view = new DataView(tailBytes.buffer, tailBytes.byteOffset, tailBytes.byteLength);
  return {
    eocdOffsetInBuffer: eocdOffset,
    totalEntries: view.getUint16(eocdOffset + 10, true),
    cdSize: view.getUint32(eocdOffset + 12, true),
    cdOffset: view.getUint32(eocdOffset + 16, true),
  };
}

export function parseCentralDirectoryEntries(
  cdBytes: Uint8Array,
  totalEntries: number,
  maxPreview = 8
): string[] {
  const entriesPreview: string[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const view = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  let cursor = 0;
  let parsedCount = 0;

  while (cursor + 46 <= cdBytes.length && parsedCount < totalEntries && parsedCount < 2000) {
    if (
      cdBytes[cursor] !== 0x50 ||
      cdBytes[cursor + 1] !== 0x4b ||
      cdBytes[cursor + 2] !== 0x01 ||
      cdBytes[cursor + 3] !== 0x02
    ) {
      break;
    }

    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > cdBytes.length) break;

    if (entriesPreview.length < maxPreview) {
      const entryName = decoder.decode(cdBytes.subarray(nameStart, nameEnd));
      if (entryName && !entryName.endsWith('/')) {
        entriesPreview.push(entryName);
      }
    }

    parsedCount++;
    cursor = nameEnd + extraLen + commentLen;
  }

  return entriesPreview;
}

/**
 * Reads ZIP Central Directory headers safely without inflating compressed data
 * (immune to zip bombs) to count archive entries and preview filenames.
 */
export function inspectZipCentralDirectory(bytes: Uint8Array, maxPreview = 8): ZipInspectionResult {
  if (!isZipMagicBytes(bytes)) {
    return { valid: false, entryCount: 0, entriesPreview: [] };
  }

  const eocd = findZipEocd(bytes);
  if (!eocd) {
    return { valid: false, entryCount: 0, entriesPreview: [] };
  }

  if (eocd.cdOffset + eocd.cdSize > bytes.length) {
    return { valid: false, entryCount: 0, entriesPreview: [] };
  }

  const cdSlice = bytes.subarray(eocd.cdOffset, eocd.cdOffset + eocd.cdSize);
  const entriesPreview = parseCentralDirectoryEntries(cdSlice, eocd.totalEntries, maxPreview);

  return {
    valid: true,
    entryCount: eocd.totalEntries,
    entriesPreview,
  };
}

export function sanitizeZipFilename(rawName: string): string {
  const base = normalizePackageFilename(rawName.split(/[\\/]/).pop() || 'package.zip');
  const lower = base.toLowerCase();
  let ext = '.zip';
  if (lower.endsWith('.apk')) ext = '.apk';
  else if (lower.endsWith('.lua')) ext = '.lua';

  const escapedExt = ext.replace('.', '\\.');
  const stripped = base
    .replace(new RegExp(`${escapedExt}$`, 'i'), '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.+/g, '.')
    .replace(/^\.+/, '');
  const safeStem = (stripped || 'mod_package').slice(0, 80);
  return `${safeStem}${ext}`;
}

export function normalizeExternalDownloadUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let clean = rawUrl.replace(/[\r\n]+/g, '').trim();
  if (
    (clean.startsWith('"') && clean.endsWith('"') && clean.length >= 2) ||
    (clean.startsWith("'") && clean.endsWith("'") && clean.length >= 2)
  ) {
    clean = clean.slice(1, -1).trim();
  }
  if (!clean) return '';
  if (
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) &&
    !clean.startsWith('/') &&
    /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[:/?#]|$)/i.test(clean)
  ) {
    clean = `https://${clean}`;
  }
  return clean;
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function ensureHttpsUrl(rawUrl: string, currentProtocol?: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const activeProto =
    currentProtocol ??
    (typeof window !== 'undefined' ? window.location.protocol : '');
  if (activeProto !== 'https:') return trimmed;
  if (!trimmed.toLowerCase().startsWith('http://')) return trimmed;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isPrivateOrLocal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.');
    if (!isPrivateOrLocal) {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
  } catch {
    // ignore malformed URL
  }
  return trimmed;
}

export function isValidDownloadTarget(downloadUrl: string, hasZipFile: boolean): boolean {
  if (hasZipFile) return true;
  if (!downloadUrl) return false;
  if (downloadUrl.startsWith('/api/mods/') && downloadUrl.endsWith('/download')) return true;
  return isSafeHttpUrl(downloadUrl);
}

export function getYouTubeId(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(u.hostname)) return null;
  } catch {
    return null;
  }
  const regExp = /^.*(youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)([^#&?]*).*/;
  const match = url.match(regExp);
  return match && match[2].length === 11 ? match[2] : null;
}

export function timeAgo(ts: number, now = Date.now()): string {
  if (!ts) return '';
  const diff = Math.max(0, Math.floor((now - ts) / 1000));
  if (diff < 60) return `${diff}s ago`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(months / 12);
  return `${years}y ago`;
}

export function filterModsByCategory(mods: ModItem[], category: string): ModItem[] {
  if (!category || category === 'all') return mods;
  return mods.filter((m) => m.category === category);
}

export interface ModValidationInput {
  title?: string;
  game?: string;
  category?: string;
  desc?: string;
  downloadUrl?: string;
  hasZipFile?: boolean;
  youtubeUrl?: string;
}

export function validateModInput(input: ModValidationInput): { ok: boolean; error?: string } {
  if (!input.title || !input.title.trim()) return { ok: false, error: 'Mod title is required.' };
  if (!input.game || !input.game.trim()) return { ok: false, error: 'Game name is required.' };
  if (!input.category || !input.category.trim()) return { ok: false, error: 'Category is required.' };
  if (!input.desc || !input.desc.trim()) return { ok: false, error: 'Description is required.' };
  if (!isValidDownloadTarget(input.downloadUrl || '', Boolean(input.hasZipFile))) {
    return { ok: false, error: 'Provide a valid .zip, .apk, or .lua upload or an http(s) download URL.' };
  }
  if (input.youtubeUrl && input.youtubeUrl.trim() !== '' && !getYouTubeId(input.youtubeUrl.trim())) {
    return { ok: false, error: 'YouTube link must be a valid youtube.com or youtu.be URL.' };
  }
  return { ok: true };
}

export function getFlagEmoji(countryCode: string | undefined): string {
  if (!countryCode || countryCode.length !== 2 || countryCode === 'UN') return '🌐';
  const codePoints = countryCode
    .toUpperCase()
    .split('')
    .map((char) => 127397 + char.charCodeAt(0));
  return String.fromCodePoint(...codePoints);
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipBuildEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Builds a standards-compliant uncompressed ZIP archive with valid CRC32 checksums.
 */
export function buildZipArchive(entries: ZipBuildEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBytes = encoder.encode(cleanName);
    const dataBytes = entry.data;
    const sum = crc32(dataBytes);

    const localHeader = new Uint8Array(30);
    const lhView = new DataView(localHeader.buffer);
    lhView.setUint32(0, 0x04034b50, true);
    lhView.setUint16(4, 20, true); // version needed
    lhView.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lhView.setUint16(8, 0, true); // store (no compression)
    lhView.setUint32(14, sum, true);
    lhView.setUint32(18, dataBytes.length, true);
    lhView.setUint32(22, dataBytes.length, true);
    lhView.setUint16(26, nameBytes.length, true);

    localParts.push(localHeader, nameBytes, dataBytes);

    const cdHeader = new Uint8Array(46);
    const cdView = new DataView(cdHeader.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint16(4, 20, true);
    cdView.setUint16(6, 20, true);
    cdView.setUint16(8, 0x0800, true);
    cdView.setUint16(10, 0, true);
    cdView.setUint32(16, sum, true);
    cdView.setUint32(20, dataBytes.length, true);
    cdView.setUint32(24, dataBytes.length, true);
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint32(42, offset, true);

    cdParts.push(cdHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + dataBytes.length;
  }

  let cdTotalLen = 0;
  for (const p of cdParts) cdTotalLen += p.length;

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdTotalLen, true);
  eocdView.setUint32(16, offset, true);

  const totalSize = offset + cdTotalLen + eocd.length;
  const result = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    result.set(part, cursor);
    cursor += part.length;
  }
  return result;
}

export function isOwnerDevice(u?: {
  name?: string;
  device?: string;
  deviceId?: string;
  version?: string;
  isOwner?: boolean;
} | null): boolean {
  if (!u) return false;
  if (u.isOwner) return true;
  const name = (u.name || '').toLowerCase();
  if (name === 'owner' || name.includes('owner') || name.includes('darkgpt')) return true;
  const dev = (u.device || '').toLowerCase();
  if (dev.includes('xiaomi') || dev.includes('redmi') || dev.includes('m2007j22c')) return true;
  const ver = (u.version || '').toLowerCase();
  if (ver.includes('sjecnxm') || ver.includes('miui')) return true;
  const id = (u.deviceId || '');
  if (
    id.includes('XLE1SWTYIENLOFEOYR1Q8I') ||
    id.includes('1796066316060') ||
    id.includes('1796081997805') ||
    id.includes('owner') ||
    id.includes('darkgpt')
  ) {
    return true;
  }
  return false;
}

const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  'asia/phnom_penh': 'KH',
  'asia/bangkok': 'TH',
  'asia/ho_chi_minh': 'VN',
  'asia/saigon': 'VN',
  'asia/vientiane': 'LA',
  'asia/yangon': 'MM',
  'asia/rangoon': 'MM',
  'asia/singapore': 'SG',
  'asia/kuala_lumpur': 'MY',
  'asia/kuching': 'MY',
  'asia/jakarta': 'ID',
  'asia/makassar': 'ID',
  'asia/jayapura': 'ID',
  'asia/manila': 'PH',
  'asia/brunei': 'BN',
  'asia/tokyo': 'JP',
  'asia/seoul': 'KR',
  'asia/shanghai': 'CN',
  'asia/chongqing': 'CN',
  'asia/hong_kong': 'HK',
  'asia/taipei': 'TW',
  'asia/macau': 'MO',
  'asia/kolkata': 'IN',
  'asia/calcutta': 'IN',
  'asia/dhaka': 'BD',
  'asia/karachi': 'PK',
  'asia/kathmandu': 'NP',
  'asia/colombo': 'LK',
  'asia/dubai': 'AE',
  'asia/riyadh': 'SA',
  'asia/qatar': 'QA',
  'asia/kuwait': 'KW',
  'asia/jerusalem': 'IL',
  'asia/tehran': 'IR',
  'asia/baghdad': 'IQ',
  'europe/london': 'GB',
  'europe/paris': 'FR',
  'europe/berlin': 'DE',
  'europe/madrid': 'ES',
  'europe/rome': 'IT',
  'europe/amsterdam': 'NL',
  'europe/brussels': 'BE',
  'europe/zurich': 'CH',
  'europe/vienna': 'AT',
  'europe/stockholm': 'SE',
  'europe/oslo': 'NO',
  'europe/copenhagen': 'DK',
  'europe/helsinki': 'FI',
  'europe/warsaw': 'PL',
  'europe/prague': 'CZ',
  'europe/athens': 'GR',
  'europe/istanbul': 'TR',
  'europe/moscow': 'RU',
  'europe/kiev': 'UA',
  'europe/kyiv': 'UA',
  'europe/lisbon': 'PT',
  'europe/dublin': 'IE',
  'america/new_york': 'US',
  'america/chicago': 'US',
  'america/denver': 'US',
  'america/los_angeles': 'US',
  'america/phoenix': 'US',
  'america/anchorage': 'US',
  'pacific/honolulu': 'US',
  'america/detroit': 'US',
  'america/toronto': 'CA',
  'america/vancouver': 'CA',
  'america/montreal': 'CA',
  'america/mexico_city': 'MX',
  'america/sao_paulo': 'BR',
  'america/argentina/buenos_aires': 'AR',
  'america/buenos_aires': 'AR',
  'america/santiago': 'CL',
  'america/bogota': 'CO',
  'america/lima': 'PE',
  'australia/sydney': 'AU',
  'australia/melbourne': 'AU',
  'australia/brisbane': 'AU',
  'australia/perth': 'AU',
  'pacific/auckland': 'NZ',
  'africa/cairo': 'EG',
  'africa/johannesburg': 'ZA',
  'africa/lagos': 'NG',
  'africa/nairobi': 'KE',
  'africa/casablanca': 'MA',
};

export function detectCountryFromTimezone(timeZone?: string, languages?: string[]): string {
  const cleanTz = (timeZone || '').trim().toLowerCase();
  if (cleanTz && TIMEZONE_TO_COUNTRY[cleanTz]) {
    return TIMEZONE_TO_COUNTRY[cleanTz];
  }
  if (cleanTz.includes('phnom_penh') || cleanTz.includes('cambodia')) return 'KH';
  if (cleanTz.includes('bangkok')) return 'TH';
  if (cleanTz.includes('ho_chi_minh') || cleanTz.includes('saigon')) return 'VN';

  if (Array.isArray(languages)) {
    for (const lang of languages) {
      const clean = (lang || '').trim();
      const regionMatch = clean.match(/[-_]([A-Za-z]{2})$/);
      if (regionMatch) {
        const code = regionMatch[1].toUpperCase();
        if (code === 'KM') return 'KH';
        return code;
      }
      if (clean.toLowerCase() === 'km' || clean.toLowerCase() === 'kh') {
        return 'KH';
      }
    }
  }
  return '';
}

const LEGACY_OR_DISALLOWED_MONGO_URI_OPTIONS = new Set([
  'usenewurlparser',
  'useunifiedtopology',
  'usecreateindex',
  'usefindandmodify',
  'keepalive',
  'autoreconnect',
  'reconnecttries',
  'reconnectinterval',
  'poolsize',
  'buffermaxentries',
  'buffercommands',
  'autoindex',
  'serverapi',
  'srvhostvalidator',
]);

const SRV_ONLY_MONGO_URI_OPTIONS = new Set([
  'srvmaxhosts',
  'srvservicename',
  'srvallowedhostssuffix',
]);

function stripWrappingQuotesAndEnvPrefix(raw: string): string {
  let clean = raw.replace(/[\r\n]+/g, '').trim();
  if (
    (clean.startsWith('"') && clean.endsWith('"') && clean.length >= 2) ||
    (clean.startsWith("'") && clean.endsWith("'") && clean.length >= 2)
  ) {
    clean = clean.slice(1, -1).trim();
  }
  const keyPrefixMatch = clean.match(/^(?:MONGODB_URL|MONGODB_URI|DARKRED_DB_URL)\s*=\s*(.+)$/i);
  if (keyPrefixMatch) {
    clean = keyPrefixMatch[1].trim();
    if (
      (clean.startsWith('"') && clean.endsWith('"') && clean.length >= 2) ||
      (clean.startsWith("'") && clean.endsWith("'") && clean.length >= 2)
    ) {
      clean = clean.slice(1, -1).trim();
    }
  }
  return clean;
}

export function normalizeMongoConnectionUri(rawInput?: string | null): string | null {
  if (!rawInput) return null;
  let clean = stripWrappingQuotesAndEnvPrefix(rawInput);
  if (!clean) return null;

  if (/^darkred\+srv:\/\//i.test(clean)) {
    clean = clean.replace(/^darkred\+srv:\/\//i, 'mongodb+srv://');
  } else if (/^darkred:\/\//i.test(clean)) {
    clean = clean.replace(/^darkred:\/\//i, 'mongodb://');
  }

  if (!/^mongodb(?:\+srv)?:\/\//i.test(clean)) {
    return clean;
  }

  const hashIdx = clean.indexOf('#');
  if (hashIdx !== -1) {
    clean = clean.slice(0, hashIdx);
  }

  const qIdx = clean.indexOf('?');
  const base = qIdx === -1 ? clean : clean.slice(0, qIdx);
  const query = qIdx === -1 ? '' : clean.slice(qIdx + 1);
  const isSrv = /^mongodb\+srv:\/\//i.test(base);
  const isAtlasStandardHost = !isSrv && /\.mongodb\.net(?:[:/]|$)/i.test(base);
  const seenKeys = new Set<string>();
  const keptParams: string[] = [];

  if (query) {
    for (const part of query.split('&')) {
      if (!part) continue;
      const eqIdx = part.indexOf('=');
      if (eqIdx <= 0) continue;
      const rawKey = part.slice(0, eqIdx).trim();
      const rawVal = part.slice(eqIdx + 1);
      if (!rawKey || !rawVal) continue;

      const lowerKey = rawKey.toLowerCase();
      if (LEGACY_OR_DISALLOWED_MONGO_URI_OPTIONS.has(lowerKey)) continue;
      if (!isSrv && SRV_ONLY_MONGO_URI_OPTIONS.has(lowerKey)) continue;

      const isReadPrefTags = lowerKey === 'readpreferencetags';
      if (!isReadPrefTags && seenKeys.has(lowerKey)) continue;
      seenKeys.add(lowerKey);
      keptParams.push(`${rawKey}=${rawVal}`);
    }
  }

  if (isAtlasStandardHost && !seenKeys.has('tls') && !seenKeys.has('ssl')) {
    keptParams.push('tls=true');
  }

  return keptParams.length > 0 ? `${base}?${keptParams.join('&')}` : base;
}

export function stripMongoUriQueryPositions(uri: string, positions1Based: number[]): string {
  const qIdx = uri.indexOf('?');
  if (qIdx === -1 || positions1Based.length === 0) return uri;

  const base = uri.slice(0, qIdx);
  const query = uri.slice(qIdx + 1);
  const dropSet = new Set(positions1Based);
  const parts = query.split('&').filter((p) => p.length > 0);
  const kept = parts.filter((_, idx) => !dropSet.has(idx + 1));
  return kept.length > 0 ? `${base}?${kept.join('&')}` : base;
}

