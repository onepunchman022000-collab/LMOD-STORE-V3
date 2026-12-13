import type {
  ActivityLogItem,
  DeviceActionLedger,
  ModItem,
  ModStatsEntry,
  SiteSettings,
  StatsData,
  ZipPackageMeta,
} from '../types/mod';
import {
  computeFastFileSha256,
  createEmptyDeviceLedger,
  ensureDeviceLedger,
  findZipEocd,
  formatFileSize,
  getPackageExtension,
  getPackageMimeType,
  isZipMagicBytes,
  normalizePackageFilename,
  parseCentralDirectoryEntries,
  recordUniqueDeviceModAction,
  sanitizeZipFilename,
} from './modUtils';

const DB_NAME = 'lmod_offline_db';
const DB_VERSION = 1;
const STORE_PACKAGES = 'packages';
const STORE_MODS = 'localMods';
const OFFLINE_STATS_KEY = 'lmod_offline_stats_v1';
const CACHED_MODS_KEY = 'lmod_cached_server_mods_v1';
const CACHED_STATS_KEY = 'lmod_cached_server_stats_v1';
const CACHED_SETTINGS_KEY = 'lmod_cached_server_settings_v1';

interface StoredPackageRecord {
  id: string;
  blob: Blob;
  filename: string;
  savedAt: number;
  sha256?: string;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PACKAGES)) {
        db.createObjectStore(STORE_PACKAGES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_MODS)) {
        db.createObjectStore(STORE_MODS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open offline storage'));
  });
}

async function inspectPackageHeaderInBrowser(file: File): Promise<{
  entryCount: number;
  entriesPreview: string[];
}> {
  const safeName = sanitizeZipFilename(file.name);
  const ext = getPackageExtension(safeName);

  if (ext === '.lua') {
    const sample = await file.slice(0, 64 * 1024).text();
    const lines = sample.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const lineCount = Math.max(1, lines.length);
    return {
      entryCount: lineCount,
      entriesPreview: [safeName, `${lineCount} script lines`],
    };
  }

  const headBytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!isZipMagicBytes(headBytes)) {
    throw new Error(`Invalid file header. File must be a genuine ${ext} package.`);
  }

  const fallbackPreview =
    ext === '.apk'
      ? ['AndroidManifest.xml', 'classes.dex']
      : [safeName];

  try {
    const tailSize = Math.min(file.size, 70 * 1024);
    const tailStart = Math.max(0, file.size - tailSize);
    const tailBytes = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
    const eocd = findZipEocd(tailBytes);
    if (!eocd) {
      return {
        entryCount: 1,
        entriesPreview: fallbackPreview,
      };
    }

    if (
      eocd.cdOffset === 0xffffffff ||
      eocd.totalEntries === 0xffff ||
      eocd.cdOffset + eocd.cdSize > file.size
    ) {
      return {
        entryCount: Math.max(1, eocd.totalEntries),
        entriesPreview: fallbackPreview,
      };
    }

    const cdEnd = Math.min(file.size, eocd.cdOffset + Math.min(eocd.cdSize, 2 * 1024 * 1024));
    const cdBytes = new Uint8Array(await file.slice(eocd.cdOffset, cdEnd).arrayBuffer());
    const entriesPreview = parseCentralDirectoryEntries(cdBytes, eocd.totalEntries, 8);
    return {
      entryCount: Math.max(1, eocd.totalEntries),
      entriesPreview: entriesPreview.length > 0 ? entriesPreview : fallbackPreview,
    };
  } catch {
    return {
      entryCount: 1,
      entriesPreview: fallbackPreview,
    };
  }
}

export function isLocalOfflinePackage(storedName?: string | null): boolean {
  return typeof storedName === 'string' && storedName.startsWith('local-idb:');
}

export async function saveLocalPackageBlob(
  file: File,
  onProgress?: (percent: number) => void
): Promise<ZipPackageMeta> {
  onProgress?.(25);
  const normalizedName = normalizePackageFilename(file.name) || file.name;
  const normalizedExt = getPackageExtension(normalizedName);
  const expectedMime = getPackageMimeType(normalizedExt);
  const needsBinaryMimeFix =
    normalizedExt !== '.lua' && (!file.type || file.type.startsWith('text/'));
  const cleanFile =
    normalizedName !== file.name || needsBinaryMimeFix
      ? new File([file], normalizedName, { type: expectedMime })
      : file;
  const safeName = sanitizeZipFilename(cleanFile.name);
  const [{ entryCount, entriesPreview }, sha256] = await Promise.all([
    inspectPackageHeaderInBrowser(cleanFile),
    computeFastFileSha256(cleanFile),
  ]);

  onProgress?.(65);
  const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const db = await openOfflineDb();

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PACKAGES, 'readwrite');
    const store = tx.objectStore(STORE_PACKAGES);
    const record: StoredPackageRecord = {
      id,
      blob: cleanFile,
      filename: safeName,
      savedAt: Date.now(),
    };
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to store package locally'));
  });

  db.close();
  onProgress?.(100);

  return {
    storedName: `local-idb:${id}`,
    originalName: safeName,
    sizeBytes: cleanFile.size,
    sizeFormatted: formatFileSize(cleanFile.size),
    entryCount,
    entriesPreview,
    uploadedAt: Date.now(),
    ...(sha256 ? { sha256 } : {}),
  };
}

export async function loadLocalPackageBlob(storedName: string): Promise<Blob | null> {
  if (!isLocalOfflinePackage(storedName)) return null;
  const id = storedName.slice('local-idb:'.length);
  const db = await openOfflineDb();

  const record = await new Promise<StoredPackageRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_PACKAGES, 'readonly');
    const req = tx.objectStore(STORE_PACKAGES).get(id);
    req.onsuccess = () => resolve(req.result as StoredPackageRecord | undefined);
    req.onerror = () => reject(req.error);
  });

  db.close();
  if (!record?.blob) return null;
  const safeName = normalizePackageFilename(record.filename) || record.filename || '';
  const ext = getPackageExtension(safeName);
  const expectedMime = getPackageMimeType(ext);
  if (ext !== '.lua' && (!record.blob.type || record.blob.type.startsWith('text/'))) {
    return record.blob.slice(0, record.blob.size, expectedMime);
  }
  return record.blob;
}

export async function loadOfflinePackageAsFile(
  storedName: string,
  originalName?: string
): Promise<File | null> {
  const blob = await loadLocalPackageBlob(storedName);
  if (!blob) return null;
  const safeName = sanitizeZipFilename(originalName || 'package.apk');
  const ext = getPackageExtension(safeName);
  const mime = getPackageMimeType(ext);
  return new File([blob], safeName, { type: mime });
}

export async function deleteLocalPackageBlob(storedName?: string | null): Promise<void> {
  if (!isLocalOfflinePackage(storedName)) return;
  const id = storedName!.slice('local-idb:'.length);
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_PACKAGES, 'readwrite');
      tx.objectStore(STORE_PACKAGES).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore cleanup failure
  }
}

export async function getCachedDownloadedPackageBlob(
  storedName?: string | null,
  expectedSha256?: string
): Promise<Blob | null> {
  if (!storedName || typeof indexedDB === 'undefined') return null;
  try {
    const db = await openOfflineDb();
    const record = await new Promise<StoredPackageRecord | undefined>((resolve) => {
      const tx = db.transaction(STORE_PACKAGES, 'readonly');
      const req = tx.objectStore(STORE_PACKAGES).get(`cache:${storedName}`);
      req.onsuccess = () => resolve(req.result as StoredPackageRecord | undefined);
      req.onerror = () => resolve(undefined);
    });
    db.close();
    if (!record?.blob) return null;
    if (expectedSha256 && record.sha256 && record.sha256 !== expectedSha256) {
      return null;
    }
    const safeName = normalizePackageFilename(record.filename) || record.filename || '';
    const ext = getPackageExtension(safeName);
    const expectedMime = getPackageMimeType(ext);
    if (ext !== '.lua' && (!record.blob.type || record.blob.type.startsWith('text/'))) {
      return record.blob.slice(0, record.blob.size, expectedMime);
    }
    return record.blob;
  } catch {
    return null;
  }
}

export async function cacheDownloadedPackageBlob(
  storedName: string,
  blob: Blob,
  filename: string,
  sha256?: string
): Promise<void> {
  if (!storedName || typeof indexedDB === 'undefined') return;
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_PACKAGES, 'readwrite');
      const record: StoredPackageRecord = {
        id: `cache:${storedName}`,
        blob,
        filename,
        savedAt: Date.now(),
        ...(sha256 ? { sha256 } : {}),
      };
      tx.objectStore(STORE_PACKAGES).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore cache quota errors
  }
}

export async function getOfflineMods(): Promise<ModItem[]> {
  try {
    const db = await openOfflineDb();
    const list = await new Promise<ModItem[]>((resolve) => {
      const tx = db.transaction(STORE_MODS, 'readonly');
      const req = tx.objectStore(STORE_MODS).getAll();
      req.onsuccess = () => resolve((req.result as ModItem[]) || []);
      req.onerror = () => resolve([]);
    });
    db.close();
    return list.sort((a, b) => b.id - a.id);
  } catch {
    return [];
  }
}

export async function saveOfflineMod(payload: Partial<ModItem>): Promise<ModItem> {
  const id = typeof payload.id === 'number' && payload.id > 0 ? payload.id : Date.now();
  const mod: ModItem = {
    id,
    title: payload.title || 'Mod Package',
    game: payload.game || 'Game',
    category: payload.category || 'action',
    desc: payload.desc || '',
    img: payload.img || (payload.images?.[0] || ''),
    images: Array.isArray(payload.images) ? payload.images : [],
    author: payload.author || 'Owner',
    version: payload.version || '1.0',
    size: payload.size || payload.zipFile?.sizeFormatted || 'Local',
    badge: payload.badge,
    features: Array.isArray(payload.features) ? payload.features : [],
    youtubeUrl: payload.youtubeUrl || '',
    videoUrl: payload.videoUrl || '',
    downloadUrl: payload.downloadUrl || '',
    mediafireUrl: payload.mediafireUrl || '',
    zipFile: payload.zipFile || null,
    extraZipFile: null,
    disableDownload: Boolean(payload.disableDownload),
  };

  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MODS, 'readwrite');
    tx.objectStore(STORE_MODS).put(mod);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to save offline mod'));
  });
  db.close();
  return mod;
}

export async function deleteOfflineMod(id: number): Promise<void> {
  try {
    const existing = await getOfflineMods();
    const target = existing.find((m) => m.id === id);
    if (target?.zipFile?.storedName) {
      await deleteLocalPackageBlob(target.zipFile.storedName);
    }
    if (target?.extraZipFile?.storedName) {
      await deleteLocalPackageBlob(target.extraZipFile.storedName);
    }
    const db = await openOfflineDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      tx.objectStore(STORE_MODS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore cleanup errors
  }
}

export interface OfflineStatsStore {
  resetEpoch: number;
  lastServerResetEpoch?: number;
  lastServerDownloadsEpoch?: number;
  lastServerLovesRatingsEpoch?: number;
  global_downloads: number;
  global_loves: number;
  global_ratings: number;
  mods: Record<string, ModStatsEntry>;
  logs: ActivityLogItem[];
  ledger: DeviceActionLedger;
}

function createEmptyOfflineStats(
  resetEpoch = 1,
  extras?: {
    lastServerResetEpoch?: number;
    lastServerDownloadsEpoch?: number;
    lastServerLovesRatingsEpoch?: number;
  }
): OfflineStatsStore {
  return {
    resetEpoch,
    lastServerResetEpoch: extras?.lastServerResetEpoch ?? resetEpoch,
    lastServerDownloadsEpoch: extras?.lastServerDownloadsEpoch ?? 1,
    lastServerLovesRatingsEpoch: extras?.lastServerLovesRatingsEpoch ?? 1,
    global_downloads: 0,
    global_loves: 0,
    global_ratings: 0,
    mods: {},
    logs: [],
    ledger: createEmptyDeviceLedger(),
  };
}

export function getOfflineStatsSnapshot(): OfflineStatsStore {
  if (typeof localStorage === 'undefined') {
    return createEmptyOfflineStats();
  }
  try {
    const raw = localStorage.getItem(OFFLINE_STATS_KEY);
    if (!raw) return createEmptyOfflineStats();
    const parsed = JSON.parse(raw) as Partial<OfflineStatsStore>;
    const resetEpoch =
      typeof parsed.resetEpoch === 'number' && parsed.resetEpoch > 0 ? parsed.resetEpoch : 1;
    return {
      resetEpoch,
      lastServerResetEpoch:
        typeof parsed.lastServerResetEpoch === 'number' && parsed.lastServerResetEpoch > 0
          ? parsed.lastServerResetEpoch
          : resetEpoch,
      lastServerDownloadsEpoch:
        typeof parsed.lastServerDownloadsEpoch === 'number' && parsed.lastServerDownloadsEpoch > 0
          ? parsed.lastServerDownloadsEpoch
          : 1,
      lastServerLovesRatingsEpoch:
        typeof parsed.lastServerLovesRatingsEpoch === 'number' &&
        parsed.lastServerLovesRatingsEpoch > 0
          ? parsed.lastServerLovesRatingsEpoch
          : 1,
      global_downloads: typeof parsed.global_downloads === 'number' ? parsed.global_downloads : 0,
      global_loves: typeof parsed.global_loves === 'number' ? parsed.global_loves : 0,
      global_ratings: typeof parsed.global_ratings === 'number' ? parsed.global_ratings : 0,
      mods: parsed.mods && typeof parsed.mods === 'object' ? parsed.mods : {},
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      ledger: ensureDeviceLedger(parsed.ledger),
    };
  } catch {
    return createEmptyOfflineStats();
  }
}

function saveOfflineStatsSnapshot(store: OfflineStatsStore): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(OFFLINE_STATS_KEY, JSON.stringify(store));
  } catch {
    // ignore storage quota errors
  }
}

export function syncOfflineStatsEpoch(epochOrStats?: number | Partial<StatsData>): void {
  if (!epochOrStats) return;
  const resetEpoch =
    typeof epochOrStats === 'number' ? epochOrStats : epochOrStats.resetEpoch;
  const downloadsEpoch =
    typeof epochOrStats === 'number' ? undefined : epochOrStats.downloadsResetEpoch;
  const lovesRatingsEpoch =
    typeof epochOrStats === 'number' ? undefined : epochOrStats.lovesRatingsResetEpoch;

  const current = getOfflineStatsSnapshot();
  let changed = false;

  if (typeof resetEpoch === 'number' && resetEpoch > 0) {
    const prevSeen = current.lastServerResetEpoch ?? 1;
    if (resetEpoch === 1) {
      if (prevSeen !== 1 || current.resetEpoch !== 1) {
        current.resetEpoch = 1;
        current.lastServerResetEpoch = 1;
        changed = true;
      }
    } else if (resetEpoch !== prevSeen) {
      saveOfflineStatsSnapshot(
        createEmptyOfflineStats(resetEpoch, {
          lastServerResetEpoch: resetEpoch,
          lastServerDownloadsEpoch:
            typeof downloadsEpoch === 'number' && downloadsEpoch > 0 ? downloadsEpoch : 1,
          lastServerLovesRatingsEpoch:
            typeof lovesRatingsEpoch === 'number' && lovesRatingsEpoch > 0 ? lovesRatingsEpoch : 1,
        })
      );
      return;
    }
  }

  if (typeof downloadsEpoch === 'number' && downloadsEpoch > 0) {
    const prevDlEpoch = current.lastServerDownloadsEpoch ?? 1;
    if (downloadsEpoch === 1) {
      if (prevDlEpoch !== 1) {
        current.lastServerDownloadsEpoch = 1;
        changed = true;
      }
    } else if (downloadsEpoch !== prevDlEpoch) {
      current.global_downloads = 0;
      current.ledger.downloadedByDevice = {};
      for (const modId of Object.keys(current.mods)) {
        current.mods[modId] = { ...current.mods[modId], downloads: 0 };
      }
      current.lastServerDownloadsEpoch = downloadsEpoch;
      changed = true;
    }
  }

  if (typeof lovesRatingsEpoch === 'number' && lovesRatingsEpoch > 0) {
    const prevLrEpoch = current.lastServerLovesRatingsEpoch ?? 1;
    if (lovesRatingsEpoch === 1) {
      if (prevLrEpoch !== 1) {
        current.lastServerLovesRatingsEpoch = 1;
        changed = true;
      }
    } else if (lovesRatingsEpoch !== prevLrEpoch) {
      current.global_loves = 0;
      current.global_ratings = 0;
      current.ledger.lovedByDevice = {};
      current.ledger.ratedByDevice = {};
      for (const modId of Object.keys(current.mods)) {
        current.mods[modId] = { ...current.mods[modId], loves: 0, ratings: 0 };
      }
      current.lastServerLovesRatingsEpoch = lovesRatingsEpoch;
      changed = true;
    }
  }

  if (changed) {
    saveOfflineStatsSnapshot(current);
  }
}

export function clearOfflineStatsField(
  field: 'global_downloads' | 'global_loves_ratings' | 'mods' | 'all',
  serverEpochs?: {
    resetEpoch?: number;
    downloadsResetEpoch?: number;
    lovesRatingsResetEpoch?: number;
  }
): void {
  const current = getOfflineStatsSnapshot();
  if (field === 'all') {
    const nextReset =
      typeof serverEpochs?.resetEpoch === 'number' && serverEpochs.resetEpoch > 0
        ? serverEpochs.resetEpoch
        : current.resetEpoch + 1;
    saveOfflineStatsSnapshot(
      createEmptyOfflineStats(nextReset, {
        lastServerResetEpoch: nextReset,
        lastServerDownloadsEpoch: serverEpochs?.downloadsResetEpoch ?? nextReset,
        lastServerLovesRatingsEpoch: serverEpochs?.lovesRatingsResetEpoch ?? nextReset,
      })
    );
    return;
  }
  if (field === 'global_downloads') {
    current.global_downloads = 0;
    current.ledger.downloadedByDevice = {};
    for (const modId of Object.keys(current.mods)) {
      current.mods[modId] = { ...current.mods[modId], downloads: 0 };
    }
    if (typeof serverEpochs?.downloadsResetEpoch === 'number' && serverEpochs.downloadsResetEpoch > 0) {
      current.lastServerDownloadsEpoch = serverEpochs.downloadsResetEpoch;
    }
  } else if (field === 'global_loves_ratings') {
    current.global_loves = 0;
    current.global_ratings = 0;
    current.ledger.lovedByDevice = {};
    current.ledger.ratedByDevice = {};
    for (const modId of Object.keys(current.mods)) {
      current.mods[modId] = { ...current.mods[modId], loves: 0, ratings: 0 };
    }
    if (
      typeof serverEpochs?.lovesRatingsResetEpoch === 'number' &&
      serverEpochs.lovesRatingsResetEpoch > 0
    ) {
      current.lastServerLovesRatingsEpoch = serverEpochs.lovesRatingsResetEpoch;
    }
  } else if (field === 'mods') {
    current.mods = {};
    current.ledger.downloadedByDevice = {};
    current.ledger.lovedByDevice = {};
    current.ledger.ratedByDevice = {};
  }
  saveOfflineStatsSnapshot(current);
}

export function hasOfflineModAction(
  actionType: 'download' | 'love' | 'rating',
  modId: number,
  deviceKey: string
): boolean {
  const store = getOfflineStatsSnapshot();
  const effectiveDevice = deviceKey.trim() || 'local-device';
  const key = String(modId);
  const map =
    actionType === 'download'
      ? store.ledger.downloadedByDevice
      : actionType === 'love'
      ? store.ledger.lovedByDevice
      : store.ledger.ratedByDevice;
  const list = map[effectiveDevice];
  return Array.isArray(list) && list.includes(key);
}

export function recordOfflineModAction(
  actionType: 'download' | 'love' | 'rating',
  modId: number,
  modTitle: string,
  deviceKey: string,
  userName: string
): { counted: boolean; snapshot: OfflineStatsStore } {
  const store = getOfflineStatsSnapshot();
  const key = String(modId);
  const effectiveDevice = deviceKey.trim() || 'local-device';
  const counted = recordUniqueDeviceModAction(store.ledger, actionType, effectiveDevice, key);
  if (!counted) {
    return { counted: false, snapshot: store };
  }

  if (!store.mods[key]) {
    store.mods[key] = { downloads: 0, loves: 0, ratings: 0 };
  }

  const actor = (userName || 'Guest').slice(0, 40);
  const nowTime = new Date().toLocaleTimeString();
  if (actionType === 'download') {
    store.global_downloads += 1;
    store.mods[key].downloads += 1;
    store.logs.unshift({
      type: 'download',
      time: nowTime,
      msg: `${actor} downloaded "${modTitle}"`,
    });
  } else if (actionType === 'love') {
    store.global_loves += 1;
    store.mods[key].loves += 1;
    store.logs.unshift({
      type: 'love',
      time: nowTime,
      msg: `${actor} loved "${modTitle}"`,
    });
  } else {
    store.global_ratings += 1;
    store.mods[key].ratings += 1;
    store.logs.unshift({
      type: 'rating',
      time: nowTime,
      msg: `${actor} rated "${modTitle}"`,
    });
  }

  if (store.logs.length > 100) {
    store.logs = store.logs.slice(0, 100);
  }

  saveOfflineStatsSnapshot(store);
  return { counted: true, snapshot: store };
}

export function mergeStatsWithOffline(serverStats?: StatsData | null): StatsData {
  if (serverStats) {
    syncOfflineStatsEpoch(serverStats);
  }
  const offline = getOfflineStatsSnapshot();

  if (!serverStats) {
    return {
      visits: 0,
      global_downloads: offline.global_downloads,
      global_loves: offline.global_loves,
      global_ratings: offline.global_ratings,
      total_users: 0,
      resetEpoch: offline.resetEpoch,
      mods: { ...offline.mods },
      logs: [...offline.logs],
    };
  }

  const mergedMods: Record<string, ModStatsEntry> = {};
  for (const [id, entry] of Object.entries(serverStats.mods || {})) {
    mergedMods[id] = {
      downloads: entry?.downloads || 0,
      loves: entry?.loves || 0,
      ratings: entry?.ratings || 0,
    };
  }

  for (const [id, entry] of Object.entries(offline.mods)) {
    const prev = mergedMods[id] || { downloads: 0, loves: 0, ratings: 0 };
    mergedMods[id] = {
      downloads: prev.downloads + (entry?.downloads || 0),
      loves: prev.loves + (entry?.loves || 0),
      ratings: prev.ratings + (entry?.ratings || 0),
    };
  }

  const combinedLogs = [...offline.logs, ...(serverStats.logs || [])].slice(0, 100);

  return {
    ...serverStats,
    global_downloads: (serverStats.global_downloads || 0) + offline.global_downloads,
    global_loves: (serverStats.global_loves || 0) + offline.global_loves,
    global_ratings: (serverStats.global_ratings || 0) + offline.global_ratings,
    mods: mergedMods,
    logs: combinedLogs,
  };
}

export function saveCachedServerMods(mods: ModItem[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CACHED_MODS_KEY, JSON.stringify(mods));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedServerMods(): ModItem[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CACHED_MODS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ModItem[]) : [];
  } catch {
    return [];
  }
}

export function saveCachedServerStats(stats: StatsData): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CACHED_STATS_KEY, JSON.stringify(stats));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedServerStats(): StatsData | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CACHED_STATS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StatsData;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function saveCachedServerSettings(settings: SiteSettings): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CACHED_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedServerSettings(): SiteSettings | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CACHED_SETTINGS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SiteSettings;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

