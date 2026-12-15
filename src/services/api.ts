import type {
  HealthStatusResponse,
  ModItem,
  SiteSettings,
  StatsData,
  TerminalStatusResponse,
  UserDevice,
  ZipPackageMeta,
} from '../types/mod';
import { computeFastFileSha256, normalizePackageFilename, planZipUploadChunks } from '../utils/modUtils';
import {
  clearOfflineStatsField,
  deleteLocalPackageBlob,
  deleteOfflineMod,
  getCachedServerMods,
  getCachedServerSettings,
  getCachedServerStats,
  getOfflineMods,
  getOfflineStatsSnapshot,
  isLocalOfflinePackage,
  loadOfflinePackageAsFile,
  mergeStatsWithOffline,
  recordOfflineModAction,
  saveCachedServerMods,
  saveCachedServerSettings,
  saveCachedServerStats,
  saveOfflineMod,
} from '../utils/offlineStore';

export type AuthRole = 'admin' | 'owner';

export interface SavedAuthSession {
  token: string;
  role: AuthRole;
  email: string;
  savedAt: number;
}

const SESSION_KEY_PREFIX = 'lmod_saved_auth_';
const ACTIVE_SESSION_KEY = 'lmod_saved_auth_active';

export function saveRoleSession(session: SavedAuthSession): void {
  try {
    const raw = JSON.stringify(session);
    localStorage.setItem(`${SESSION_KEY_PREFIX}${session.role}`, raw);
    localStorage.setItem(ACTIVE_SESSION_KEY, raw);
  } catch {
    // ignore storage quota error
  }
}

export function getSavedSession(preferredRole?: AuthRole): SavedAuthSession | null {
  try {
    const keys = preferredRole
      ? [`${SESSION_KEY_PREFIX}${preferredRole}`, ACTIVE_SESSION_KEY]
      : [ACTIVE_SESSION_KEY, `${SESSION_KEY_PREFIX}owner`, `${SESSION_KEY_PREFIX}admin`];

    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<SavedAuthSession>;
      if (
        typeof parsed?.token === 'string' &&
        parsed.token.length > 10 &&
        (parsed.role === 'admin' || parsed.role === 'owner')
      ) {
        // An owner token is valid for both owner and admin panels
        if (preferredRole === 'owner' && parsed.role !== 'owner') continue;
        return {
          token: parsed.token,
          role: parsed.role,
          email: typeof parsed.email === 'string' ? parsed.email : '',
          savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function clearSavedSessions(role?: AuthRole): void {
  try {
    if (role) {
      localStorage.removeItem(`${SESSION_KEY_PREFIX}${role}`);
      const activeRaw = localStorage.getItem(ACTIVE_SESSION_KEY);
      if (activeRaw) {
        const parsed = JSON.parse(activeRaw) as Partial<SavedAuthSession>;
        if (parsed?.role === role) {
          localStorage.removeItem(ACTIVE_SESSION_KEY);
        }
      }
      return;
    }
    localStorage.removeItem(`${SESSION_KEY_PREFIX}admin`);
    localStorage.removeItem(`${SESSION_KEY_PREFIX}owner`);
    localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // ignore storage error
  }
}

export interface AuthStatusResponse {
  role: AuthRole;
  needsSetup: boolean;
  envConfigured: boolean;
  adminPanelEnabled: boolean;
}

export interface AuthActionResponse {
  ok: boolean;
  token?: string;
  role?: AuthRole;
  email?: string;
  error?: string;
}

export async function fetchSettings(): Promise<SiteSettings> {
  try {
    const res = await fetch('/api/settings', { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to load settings');
    const data = (await res.json()) as SiteSettings;
    saveCachedServerSettings(data);
    return data;
  } catch (err) {
    const cached = getCachedServerSettings();
    if (cached) return cached;
    throw err;
  }
}

export async function fetchMods(): Promise<ModItem[]> {
  const offlineMods = await getOfflineMods();
  const offlineIds = new Set(offlineMods.map((m) => m.id));
  try {
    const res = await fetch('/api/mods', { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to load mods');
    const serverMods = (await res.json()) as ModItem[];
    saveCachedServerMods(serverMods);
    if (offlineMods.length === 0) return serverMods;
    return [...offlineMods, ...serverMods.filter((m) => !offlineIds.has(m.id))];
  } catch (err) {
    const cachedServerMods = getCachedServerMods();
    if (offlineMods.length > 0 || cachedServerMods.length > 0) {
      return [...offlineMods, ...cachedServerMods.filter((m) => !offlineIds.has(m.id))];
    }
    throw err;
  }
}

export async function fetchStats(options?: {
  throwOnNetworkError?: boolean;
}): Promise<StatsData> {
  try {
    const res = await fetch('/api/stats', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Failed to load stats (${res.status})`);
    const serverStats = (await res.json()) as StatsData;
    saveCachedServerStats(serverStats);
    return mergeStatsWithOffline(serverStats);
  } catch (err) {
    if (options?.throwOnNetworkError) {
      throw err;
    }
    return mergeStatsWithOffline(getCachedServerStats());
  }
}

export interface ModStatActionCounts {
  global_downloads: number;
  global_loves: number;
  global_ratings: number;
  mod: { downloads: number; loves: number; ratings: number };
}

export async function recordModStatActionApi(params: {
  actionType: 'download' | 'love' | 'rating';
  modId: number;
  modTitle: string;
  userName: string;
  deviceId: string;
  isLocalMod?: boolean;
}): Promise<{
  ok: boolean;
  counted: boolean;
  offline?: boolean;
  persistedToDb?: boolean;
  counts?: ModStatActionCounts;
  error?: string;
}> {
  const { actionType, modId, modTitle, userName, deviceId, isLocalMod } = params;
  const isOfflineEnv = typeof navigator !== 'undefined' && navigator.onLine === false;

  if (isLocalMod || isOfflineEnv) {
    const { counted } = recordOfflineModAction(actionType, modId, modTitle, deviceId, userName);
    return { ok: true, counted, offline: true };
  }

  try {
    const res = await fetch(`/api/stats/action/${actionType}/${modId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName, deviceId }),
    });

    if (res.status === 404 || res.status >= 500) {
      // Mod may be local-only or server temporarily unreachable: track locally so counts always add up
      const { counted } = recordOfflineModAction(actionType, modId, modTitle, deviceId, userName);
      return { ok: true, counted, offline: true };
    }

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      counted?: boolean;
      persistedToDb?: boolean;
      counts?: ModStatActionCounts;
      error?: string;
    };
    if (!res.ok) {
      return { ok: false, counted: false, error: data.error || 'Action failed' };
    }
    return {
      ok: true,
      counted: Boolean(data.counted),
      offline: false,
      persistedToDb: Boolean(data.persistedToDb),
      counts: data.counts,
    };
  } catch {
    const { counted } = recordOfflineModAction(actionType, modId, modTitle, deviceId, userName);
    return { ok: true, counted, offline: true };
  }
}

export async function fetchTerminalStatus(): Promise<TerminalStatusResponse> {
  const [offlineMods, offlineStats] = await Promise.all([
    getOfflineMods(),
    Promise.resolve(getOfflineStatsSnapshot()),
  ]);

  try {
    const res = await fetch('/api/terminal', { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to load terminal status');
    const serverData = (await res.json()) as TerminalStatusResponse;
    return {
      ...serverData,
      downloads: (serverData.downloads || 0) + offlineStats.global_downloads,
      loves: (serverData.loves || 0) + offlineStats.global_loves,
      ratings: (serverData.ratings || 0) + offlineStats.global_ratings,
      modsCount: (serverData.modsCount || 0) + offlineMods.length,
      logs: [...offlineStats.logs, ...(serverData.logs || [])].slice(0, 60),
    };
  } catch {
    const cachedStats = getCachedServerStats();
    const cachedMods = getCachedServerMods();
    const offlineIds = new Set(offlineMods.map((m) => m.id));
    const totalCachedMods =
      offlineMods.length + cachedMods.filter((m) => !offlineIds.has(m.id)).length;
    return {
      onlineCount: 0,
      totalDevices: cachedStats?.total_users || 0,
      dbBackend: 'local',
      uptimeSec: 0,
      visits: cachedStats?.visits || 0,
      downloads: (cachedStats?.global_downloads || 0) + offlineStats.global_downloads,
      loves: (cachedStats?.global_loves || 0) + offlineStats.global_loves,
      ratings: (cachedStats?.global_ratings || 0) + offlineStats.global_ratings,
      modsCount: totalCachedMods,
      onlineDevices: [],
      logs: [...offlineStats.logs, ...(cachedStats?.logs || [])].slice(0, 60),
    };
  }
}

export async function heartbeatDevice(userRecordId: string): Promise<{ ok: boolean; blocked?: boolean }> {
  const res = await fetch('/api/user-verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: userRecordId }),
  });
  if (!res.ok) return { ok: false };
  return res.json();
}

export async function fetchAuthStatus(role: AuthRole): Promise<AuthStatusResponse> {
  const res = await fetch(`/api/auth/status?role=${role}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('Failed to check auth status');
  return res.json();
}

export async function bootstrapRole(
  role: AuthRole,
  email: string,
  password: string
): Promise<AuthActionResponse> {
  const res = await fetch('/api/auth/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role, email, password }),
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data.error || 'Setup failed' };
  return data;
}

export async function loginRole(
  role: AuthRole,
  email: string,
  password: string
): Promise<AuthActionResponse> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, type: role }),
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data.error || 'Invalid credentials' };
  return data;
}

export async function verifyRoleToken(
  token: string,
  requiredRole: AuthRole = 'admin'
): Promise<{ ok: boolean; role?: AuthRole; email?: string }> {
  const res = await fetch(`/api/verify?role=${requiredRole}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!res.ok) return { ok: false };
  return res.json();
}

export async function logoutApi(token: string): Promise<void> {
  await fetch('/api/logout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}

export async function fetchUsers(token: string): Promise<UserDevice[]> {
  const res = await fetch('/api/users', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error('Failed to load users');
  return res.json();
}

export async function toggleBlockUserApi(
  token: string,
  id: string
): Promise<{ ok: boolean; isBlocked?: boolean; error?: string }> {
  const res = await fetch(`/api/users/${encodeURIComponent(id)}/block`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data.error || 'Failed to toggle user block' };
  return data;
}

export async function deleteUserApi(
  token: string,
  id: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data.error || 'Failed to delete device' };
  return data;
}

export async function saveSettingsApi(
  token: string,
  patch: Partial<SiteSettings>
): Promise<{ ok: boolean; settings?: SiteSettings; error?: string }> {
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, error: data.error || 'Failed to save settings' };
  return data;
}

async function promoteLocalPackageToServer(
  token: string,
  pkgMeta?: ZipPackageMeta | null,
  onProgress?: (info: ZipUploadProgress) => void
): Promise<{
  ok: boolean;
  zipFile: ZipPackageMeta | null;
  oldLocalStoredName?: string;
  networkFailure?: boolean;
  error?: string;
}> {
  if (!pkgMeta || !isLocalOfflinePackage(pkgMeta.storedName)) {
    return { ok: true, zipFile: pkgMeta ?? null };
  }

  const file = await loadOfflinePackageAsFile(pkgMeta.storedName, pkgMeta.originalName);
  if (!file) {
    return {
      ok: false,
      zipFile: null,
      error: 'Offline package file was removed from device storage.',
    };
  }

  try {
    const uploadRes = await uploadZipWithProgress(
      token,
      file,
      (info) => {
        onProgress?.(info);
      },
      { filename: pkgMeta.originalName }
    );
    if (!uploadRes.ok || !uploadRes.zipFile) {
      const msg = uploadRes.error || 'Failed to upload offline package to server.';
      return {
        ok: false,
        zipFile: null,
        networkFailure:
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          /network|abort|failed to fetch|timeout|unreachable/i.test(msg),
        error: msg,
      };
    }
    return {
      ok: true,
      zipFile: uploadRes.zipFile,
      oldLocalStoredName: pkgMeta.storedName,
    };
  } catch {
    return {
      ok: false,
      zipFile: null,
      networkFailure: true,
      error: 'Network error while uploading offline package.',
    };
  }
}

export async function updateModPackageApi(
  token: string,
  modId: number,
  zipFile: ZipPackageMeta | null,
  size?: string,
  slot: 'primary' | 'extra' = 'primary',
  onProgress?: (info: ZipUploadProgress) => void
): Promise<{ ok: boolean; mod?: ModItem; savedOfflineOnly?: boolean; error?: string }> {
  const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  let serverZipFile = zipFile;
  let localStoredToCleanup: string | undefined;

  if (zipFile && isLocalOfflinePackage(zipFile.storedName)) {
    if (!isBrowserOffline) {
      const promoted = await promoteLocalPackageToServer(token, zipFile, onProgress);
      if (promoted.ok && promoted.zipFile) {
        serverZipFile = promoted.zipFile;
        localStoredToCleanup = promoted.oldLocalStoredName;
      } else if (!promoted.networkFailure) {
        return { ok: false, error: promoted.error || 'Failed to upload offline package.' };
      }
    }

    if (isLocalOfflinePackage(serverZipFile?.storedName)) {
      try {
        const existingList = await getOfflineMods();
        const cachedList = getCachedServerMods();
        const existing =
          existingList.find((m) => m.id === modId) ||
          cachedList.find((m) => m.id === modId);
        const prevStored =
          slot === 'extra' ? existing?.extraZipFile?.storedName : existing?.zipFile?.storedName;
        if (prevStored && prevStored !== zipFile.storedName && isLocalOfflinePackage(prevStored)) {
          await deleteLocalPackageBlob(prevStored);
        }
        const mod = await saveOfflineMod({
          ...(existing || { id: modId }),
          id: modId,
          ...(slot === 'extra' ? { extraZipFile: zipFile } : { zipFile }),
          size: size || existing?.size || zipFile.sizeFormatted,
          downloadUrl: '',
        });
        return { ok: true, mod, savedOfflineOnly: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to update local package.',
        };
      }
    }
  }

  if (slot === 'extra' && !serverZipFile && isBrowserOffline) {
    try {
      const existingList = await getOfflineMods();
      const cachedList = getCachedServerMods();
      const existing =
        existingList.find((m) => m.id === modId) ||
        cachedList.find((m) => m.id === modId);
      if (existing) {
        if (
          existing.extraZipFile?.storedName &&
          isLocalOfflinePackage(existing.extraZipFile.storedName)
        ) {
          await deleteLocalPackageBlob(existing.extraZipFile.storedName);
        }
        const mod = await saveOfflineMod({ ...existing, extraZipFile: null });
        return { ok: true, mod, savedOfflineOnly: true };
      }
    } catch {
      // fall through to network request
    }
  }

  try {
    const res = await fetch(`/api/mods/${modId}/package`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        slot,
        zipFile: serverZipFile,
        size: size || serverZipFile?.sizeFormatted,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      mod?: ModItem;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.mod) {
      return { ok: false, error: data.error || 'Failed to update mod package on server.' };
    }
    if (localStoredToCleanup) {
      await deleteLocalPackageBlob(localStoredToCleanup);
    }
    await deleteOfflineMod(modId);
    return { ok: true, mod: data.mod, savedOfflineOnly: false };
  } catch {
    return {
      ok: false,
      error: 'Network error while updating package on server. Please try again.',
    };
  }
}

export async function saveModApi(
  token: string,
  payload: Partial<ModItem>,
  onProgress?: (info: ZipUploadProgress) => void
): Promise<{ ok: boolean; mod?: ModItem; savedOfflineOnly?: boolean; error?: string }> {
  const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

  if (isBrowserOffline) {
    try {
      const mod = await saveOfflineMod(payload);
      return { ok: true, mod, savedOfflineOnly: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to save mod locally.',
      };
    }
  }

  let effectivePayload: Partial<ModItem> = { ...payload };
  let localPrimaryToCleanup: string | undefined;

  if (payload.zipFile && isLocalOfflinePackage(payload.zipFile.storedName)) {
    const promoted = await promoteLocalPackageToServer(token, payload.zipFile, onProgress);
    if (!promoted.ok || !promoted.zipFile) {
      if (promoted.networkFailure) {
        try {
          const mod = await saveOfflineMod(payload);
          return { ok: true, mod, savedOfflineOnly: true };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to save mod locally.',
          };
        }
      }
      return {
        ok: false,
        error: promoted.error || 'Failed to upload offline .apk package to server.',
      };
    }
    localPrimaryToCleanup = promoted.oldLocalStoredName;
    effectivePayload = {
      ...effectivePayload,
      zipFile: promoted.zipFile,
      extraZipFile: null,
      size: effectivePayload.size || promoted.zipFile.sizeFormatted,
    };
  }

  try {
    const res = await fetch('/api/mods', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(effectivePayload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      mod?: ModItem;
      error?: string;
    };
    if (!res.ok) return { ok: false, error: data.error || 'Failed to save mod' };
    if (localPrimaryToCleanup) {
      await deleteLocalPackageBlob(localPrimaryToCleanup);
    }
    if (data.mod?.id) {
      await deleteOfflineMod(data.mod.id);
    }
    return { ok: Boolean(data.ok), mod: data.mod, savedOfflineOnly: false, error: data.error };
  } catch {
    if (payload.id && !localPrimaryToCleanup) {
      return { ok: false, error: 'Network error while updating mod on server. Please retry.' };
    }
    try {
      const mod = await saveOfflineMod(
        localPrimaryToCleanup
          ? { ...effectivePayload }
          : payload
      );
      return { ok: true, mod, savedOfflineOnly: true };
    } catch {
      return { ok: false, error: 'Failed to save mod' };
    }
  }
}

export interface OfflineSyncProgress {
  currentTitle: string;
  index: number;
  total: number;
  uploadProgress?: ZipUploadProgress;
}

let activeOfflineSyncPromise: Promise<{
  syncedCount: number;
  failedCount: number;
  lastError?: string;
}> | null = null;

export async function syncOfflineModsToServer(
  token: string,
  onProgress?: (info: OfflineSyncProgress) => void
): Promise<{ syncedCount: number; failedCount: number; lastError?: string }> {
  if (!token) return { syncedCount: 0, failedCount: 0 };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { syncedCount: 0, failedCount: 0 };
  }
  if (activeOfflineSyncPromise) {
    return activeOfflineSyncPromise;
  }

  activeOfflineSyncPromise = (async () => {
    let syncedCount = 0;
    let failedCount = 0;
    let lastError: string | undefined;
    try {
      const offlineMods = await getOfflineMods();
      const total = offlineMods.length;
      for (let i = 0; i < offlineMods.length; i++) {
        const localMod = offlineMods[i];
        let zipToPublish = localMod.zipFile || null;
        let cleanupStoredName: string | undefined;

        onProgress?.({
          currentTitle: localMod.title,
          index: i + 1,
          total,
        });

        if (zipToPublish && isLocalOfflinePackage(zipToPublish.storedName)) {
          const promoted = await promoteLocalPackageToServer(token, zipToPublish, (upInfo) => {
            onProgress?.({
              currentTitle: localMod.title,
              index: i + 1,
              total,
              uploadProgress: upInfo,
            });
          });
          if (!promoted.ok || !promoted.zipFile) {
            failedCount += 1;
            lastError = promoted.error;
            continue;
          }
          cleanupStoredName = promoted.oldLocalStoredName;
          zipToPublish = promoted.zipFile;
        }

        const res = await fetch('/api/mods', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            id: localMod.id,
            title: localMod.title,
            game: localMod.game,
            category: localMod.category,
            desc: localMod.desc,
            images: localMod.images,
            author: localMod.author,
            version: localMod.version,
            size: localMod.size || zipToPublish?.sizeFormatted || '15MB',
            badge: localMod.badge,
            features: localMod.features,
            youtubeUrl: localMod.youtubeUrl,
            downloadUrl: zipToPublish ? '' : localMod.downloadUrl,
            mediafireUrl: localMod.mediafireUrl,
            zipFile: zipToPublish,
            extraZipFile: null,
            disableDownload: Boolean(localMod.disableDownload),
          }),
        });

        if (res.ok) {
          if (cleanupStoredName) {
            await deleteLocalPackageBlob(cleanupStoredName);
          }
          await deleteOfflineMod(localMod.id);
          syncedCount += 1;
        } else {
          failedCount += 1;
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          lastError = errBody.error || `Server rejected mod (${res.status})`;
        }
      }
    } catch (err) {
      failedCount += 1;
      lastError = err instanceof Error ? err.message : 'Network error syncing offline mods.';
    } finally {
      activeOfflineSyncPromise = null;
    }
    return { syncedCount, failedCount, lastError };
  })();

  return activeOfflineSyncPromise;
}

export async function toggleModDownloadApi(
  token: string,
  mod: ModItem
): Promise<{ ok: boolean; mod?: ModItem; error?: string }> {
  const nextDisabled = !Boolean(mod.disableDownload);
  const isLocalMod =
    isLocalOfflinePackage(mod.zipFile?.storedName) ||
    isLocalOfflinePackage(mod.extraZipFile?.storedName);

  if (isLocalMod || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    try {
      const updated = await saveOfflineMod({
        ...mod,
        disableDownload: nextDisabled,
      });
      return { ok: true, mod: updated };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to toggle offline mod download.',
      };
    }
  }

  try {
    const res = await fetch(`/api/mods/${mod.id}/toggle-download`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      mod?: ModItem;
      error?: string;
    };
    if (!res.ok) {
      return { ok: false, error: data.error || 'Failed to update download status' };
    }
    return { ok: Boolean(data.ok), mod: data.mod, error: data.error };
  } catch {
    return { ok: false, error: 'Network error while updating mod download status.' };
  }
}

export async function deleteModApi(
  token: string,
  id: number
): Promise<{ ok: boolean; error?: string }> {
  await deleteOfflineMod(id);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: true };
  }
  try {
    const res = await fetch(`/api/mods/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data.error || 'Failed to delete mod' };
    return data;
  } catch {
    return { ok: true };
  }
}

export async function clearLogsApi(token: string): Promise<boolean> {
  const res = await fetch('/api/stats/logs/clear', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.ok;
}

export async function resetStatApi(
  token: string,
  field: 'visits' | 'visits_minus_one' | 'global_downloads' | 'global_loves_ratings' | 'mods'
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/stats/reset/${field}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    resetEpoch?: number;
    downloadsResetEpoch?: number;
    lovesRatingsResetEpoch?: number;
  };
  if (!res.ok) return { ok: false, error: data.error || 'Failed to reset stat' };
  if (field === 'global_downloads' || field === 'global_loves_ratings' || field === 'mods') {
    clearOfflineStatsField(field, {
      resetEpoch: data.resetEpoch,
      downloadsResetEpoch: data.downloadsResetEpoch,
      lovesRatingsResetEpoch: data.lovesRatingsResetEpoch,
    });
  }
  return { ok: Boolean(data.ok), error: data.error };
}

export async function resetAllDataApi(token: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/api/stats/reset/all', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    resetEpoch?: number;
  };
  if (!res.ok) return { ok: false, error: data.error || 'Failed to reset all data' };
  clearOfflineStatsField('all', {
    resetEpoch: data.resetEpoch,
    downloadsResetEpoch: data.resetEpoch,
    lovesRatingsResetEpoch: data.resetEpoch,
  });
  return { ok: Boolean(data.ok), error: data.error };
}

export async function fetchHealthStatus(): Promise<HealthStatusResponse> {
  const res = await fetch('/api/health', { cache: 'no-store' });
  if (!res.ok) throw new Error('Failed to check backend health');
  return res.json();
}

export async function downloadOwnerBackupJson(
  token: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/api/owner/backup', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    return { ok: false, error: data.error || 'Failed to export backup JSON' };
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lmod-free-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return { ok: true };
}

export async function restoreOwnerBackupJson(
  token: string,
  payload: unknown
): Promise<{ ok: boolean; modsCount?: number; visits?: number; downloads?: number; error?: string }> {
  const res = await fetch('/api/owner/restore', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data.error || 'Failed to restore backup JSON' };
  }
  return data;
}

export async function downloadRenderBundleZip(token: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/api/owner/export-render-zip', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    return { ok: false, error: data.error || 'Failed to export Render bundle' };
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'lmod-free-render.zip';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return { ok: true };
}

export interface ZipUploadProgress {
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  speedBps: number;
  etaSec: number;
  stage: 'hashing' | 'uploading' | 'finalizing';
}

export interface ZipUploadResult {
  ok: boolean;
  zipFile?: ZipPackageMeta;
  error?: string;
  aborted?: boolean;
}

function sendRawChunkXhr(
  url: string,
  token: string,
  body: Blob,
  headers: Record<string, string>,
  onLoaded: (loaded: number) => void,
  registerXhr: (xhr: XMLHttpRequest) => () => void,
  signal?: AbortSignal
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('ABORTED'));
      return;
    }

    const xhr = new XMLHttpRequest();
    const unregister = registerXhr(xhr);
    xhr.open('POST', url, true);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    for (const [k, v] of Object.entries(headers)) {
      if (v) xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onLoaded(Math.min(body.size, event.loaded));
      }
    };

    xhr.onload = () => {
      unregister();
      if (xhr.status >= 200 && xhr.status < 300) {
        onLoaded(body.size);
      }
      resolve({ status: xhr.status, text: xhr.responseText });
    };

    xhr.onerror = () => {
      unregister();
      reject(new Error('NETWORK_ERROR'));
    };

    xhr.onabort = () => {
      unregister();
      reject(new Error('ABORTED'));
    };

    xhr.send(body);
  });
}

export async function uploadZipWithProgress(
  token: string,
  file: File,
  onProgress: (progress: ZipUploadProgress) => void,
  options?: { signal?: AbortSignal; filename?: string }
): Promise<ZipUploadResult> {
  const signal = options?.signal;
  const uploadFilename = normalizePackageFilename(options?.filename || file.name) || file.name;
  const totalBytes = file.size;

  const emitProgress = (
    loadedBytes: number,
    speedBps: number,
    stage: ZipUploadProgress['stage']
  ) => {
    const clamped = Math.min(totalBytes, Math.max(0, loadedBytes));
    const percent =
      stage === 'finalizing'
        ? 99
        : totalBytes > 0
        ? Math.min(99, Math.round((clamped / totalBytes) * 100))
        : 0;
    const remaining = Math.max(0, totalBytes - clamped);
    const etaSec = speedBps > 0 ? remaining / speedBps : 0;
    onProgress({
      percent,
      loadedBytes: clamped,
      totalBytes,
      speedBps,
      etaSec,
      stage,
    });
  };

  if (signal?.aborted) {
    return { ok: false, aborted: true, error: 'Upload cancelled.' };
  }

  const plan = planZipUploadChunks(totalBytes);
  // Start SHA-256 only in parallel for chunked uploads; raw uploads let Node compute SHA-256 natively in ~1ms
  const backgroundShaPromise =
    plan.mode === 'chunked' ? computeFastFileSha256(file) : Promise.resolve('');

  const activeXhrs = new Set<XMLHttpRequest>();
  const registerXhr = (xhr: XMLHttpRequest) => {
    activeXhrs.add(xhr);
    return () => activeXhrs.delete(xhr);
  };

  let uploadId = '';
  const abortAll = () => {
    for (const xhr of activeXhrs) {
      try {
        xhr.abort();
      } catch {
        // ignore abort errors
      }
    }
    activeXhrs.clear();
    if (uploadId) {
      void fetch(`/api/upload-zip/abort/${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
        keepalive: true,
      }).catch(() => {});
    }
  };

  const onAbortEvent = () => abortAll();
  signal?.addEventListener('abort', onAbortEvent, { once: true });

  const startTime = performance.now();
  let lastTickTime = startTime;
  let lastEmitTime = 0;
  let lastTickBytes = 0;
  let smoothedBps = 0;

  const updateThroughput = (loaded: number, stage: ZipUploadProgress['stage'], force = false) => {
    const now = performance.now();
    const dt = (now - lastTickTime) / 1000;
    if (dt >= 0.08) {
      const instBps = Math.max(0, (loaded - lastTickBytes) / dt);
      smoothedBps = smoothedBps > 0 ? smoothedBps * 0.65 + instBps * 0.35 : instBps;
      lastTickTime = now;
      lastTickBytes = loaded;
    } else if (smoothedBps === 0 && now - startTime > 30) {
      smoothedBps = loaded / Math.max(0.03, (now - startTime) / 1000);
    }
    if (force || now - lastEmitTime >= 40) {
      lastEmitTime = now;
      emitProgress(loaded, smoothedBps, stage);
    }
  };

  try {
    // Fast path (<= 16 MB): instant single raw binary stream with automatic transient retry
    if (plan.mode === 'raw') {
      emitProgress(0, 0, 'uploading');
      let lastRes: { status: number; text: string } | null = null;
      let lastErr: unknown = null;

      for (let attempt = 0; attempt < 3; attempt++) {
        if (signal?.aborted) throw new Error('ABORTED');
        try {
          lastRes = await sendRawChunkXhr(
            '/api/upload-zip/raw',
            token,
            file,
            {
              'X-File-Name': encodeURIComponent(uploadFilename),
            },
            (loaded) => updateThroughput(loaded, 'uploading', loaded >= totalBytes),
            registerXhr,
            signal
          );
          if (lastRes.status < 500 && lastRes.status !== 429) {
            break;
          }
        } catch (err) {
          if (err instanceof Error && err.message === 'ABORTED') throw err;
          lastErr = err;
        }
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }

      if (!lastRes) {
        throw lastErr instanceof Error ? lastErr : new Error('NETWORK_ERROR');
      }

      let parsed: { ok?: boolean; zipFile?: ZipPackageMeta; error?: string } = {};
      try {
        parsed = JSON.parse(lastRes.text);
      } catch {
        return { ok: false, error: 'Unexpected server response during package upload' };
      }

      if (lastRes.status >= 200 && lastRes.status < 300 && parsed.ok && parsed.zipFile) {
        onProgress({
          percent: 100,
          loadedBytes: totalBytes,
          totalBytes,
          speedBps: smoothedBps,
          etaSec: 0,
          stage: 'finalizing',
        });
        return { ok: true, zipFile: parsed.zipFile };
      }
      return { ok: false, error: parsed.error || 'Upload failed' };
    }

    // Large file path (> 16 MB up to 1 GB): 6x parallel 8 MB raw binary chunks
    emitProgress(0, 0, 'uploading');
    const initRes = await fetch('/api/upload-zip/init', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        filename: uploadFilename,
        sizeBytes: totalBytes,
        chunkSize: plan.chunkSize,
      }),
      signal,
    });
    const initData = (await initRes.json().catch(() => ({}))) as {
      ok?: boolean;
      uploadId?: string;
      error?: string;
    };
    if (!initRes.ok || !initData.ok || !initData.uploadId) {
      return { ok: false, error: initData.error || 'Failed to initialize package upload' };
    }

    uploadId = initData.uploadId;
    const chunkLoaded = new Float64Array(plan.totalChunks);
    const reportAllChunks = (force = false) => {
      let sum = 0;
      for (let i = 0; i < chunkLoaded.length; i++) sum += chunkLoaded[i];
      updateThroughput(sum, 'uploading', force);
    };

    let nextJobIdx = 0;
    const CONCURRENCY = Math.min(6, plan.totalChunks);

    const runWorker = async () => {
      while (true) {
        if (signal?.aborted) throw new Error('ABORTED');
        const idx = nextJobIdx++;
        if (idx >= plan.chunks.length) break;

        const chunk = plan.chunks[idx];
        const blob = file.slice(chunk.start, chunk.end);
        let uploaded = false;
        let lastError = 'Chunk upload failed';

        for (let attempt = 0; attempt < 3 && !uploaded; attempt++) {
          if (signal?.aborted) throw new Error('ABORTED');
          try {
            const res = await sendRawChunkXhr(
              `/api/upload-zip/chunk/${encodeURIComponent(uploadId)}/${chunk.index}`,
              token,
              blob,
              {},
              (loaded) => {
                chunkLoaded[chunk.index] = loaded;
                reportAllChunks(false);
              },
              registerXhr,
              signal
            );

            if (res.status >= 200 && res.status < 300) {
              chunkLoaded[chunk.index] = chunk.end - chunk.start;
              reportAllChunks(true);
              uploaded = true;
            } else {
              const errJson = JSON.parse(res.text || '{}') as { error?: string };
              lastError = errJson.error || `Server rejected chunk ${chunk.index}`;
              if (res.status >= 400 && res.status < 500 && res.status !== 429) {
                throw new Error(lastError);
              }
            }
          } catch (err) {
            if (err instanceof Error && err.message === 'ABORTED') throw err;
            if (err instanceof Error && err.message !== 'NETWORK_ERROR') {
              lastError = err.message;
              if (attempt === 2) throw err;
            }
            await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
          }
        }

        if (!uploaded) {
          throw new Error(lastError);
        }
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, () => runWorker()));

    if (signal?.aborted) {
      return { ok: false, aborted: true, error: 'Upload cancelled.' };
    }

    emitProgress(totalBytes, smoothedBps, 'finalizing');
    const sha256 = await backgroundShaPromise;

    const completeRes = await fetch(`/api/upload-zip/complete/${encodeURIComponent(uploadId)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ sha256 }),
      signal,
    });
    const completeData = (await completeRes.json().catch(() => ({}))) as {
      ok?: boolean;
      zipFile?: ZipPackageMeta;
      error?: string;
    };

    if (!completeRes.ok || !completeData.ok || !completeData.zipFile) {
      return { ok: false, error: completeData.error || 'Failed to finalize package upload' };
    }

    onProgress({
      percent: 100,
      loadedBytes: totalBytes,
      totalBytes,
      speedBps: smoothedBps,
      etaSec: 0,
      stage: 'finalizing',
    });

    return { ok: true, zipFile: completeData.zipFile };
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.message === 'ABORTED')) {
      return { ok: false, aborted: true, error: 'Upload cancelled.' };
    }
    if (uploadId) abortAll();
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error while uploading package file',
    };
  } finally {
    signal?.removeEventListener('abort', onAbortEvent);
  }
}

export interface ModDownloadProgress {
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  speedBps: number;
  etaSec: number;
  stage: 'connecting' | 'downloading' | 'verifying' | 'complete' | 'error';
}

export interface ModDownloadResult {
  ok: boolean;
  blob?: Blob;
  filename?: string;
  aborted?: boolean;
  error?: string;
  collectedChunks?: Uint8Array[];
}

export async function downloadModFileWithProgress(
  modId: number,
  fallbackFilename: string,
  fallbackTotalBytes: number,
  onProgress: (progress: ModDownloadProgress) => void,
  signal?: AbortSignal,
  startOffset = 0,
  initialChunks: Uint8Array[] = []
): Promise<ModDownloadResult> {
  onProgress({
    percent: 0,
    loadedBytes: 0,
    totalBytes: fallbackTotalBytes,
    speedBps: 0,
    etaSec: 0,
    stage: 'connecting',
  });

  const url = `/api/mods/${modId}/download`;
  const startTime = performance.now();
  let lastTick = startTime;
  let lastEmit = 0;
  let lastBytes = 0;
  let smoothedBps = 0;

  const emitSample = (
    loadedBytes: number,
    totalBytes: number,
    stage: ModDownloadProgress['stage'],
    force = false
  ) => {
    const now = performance.now();
    const dt = (now - lastTick) / 1000;
    if (dt >= 0.06) {
      const instBps = Math.max(0, (loadedBytes - lastBytes) / dt);
      smoothedBps = smoothedBps > 0 ? smoothedBps * 0.65 + instBps * 0.35 : instBps;
      lastTick = now;
      lastBytes = loadedBytes;
    } else if (smoothedBps === 0 && now - startTime > 30) {
      smoothedBps = loadedBytes / Math.max(0.03, (now - startTime) / 1000);
    }
    if (!force && now - lastEmit < 30) return;
    lastEmit = now;

    const effectiveTotal = Math.max(totalBytes, loadedBytes);
    const percent =
      stage === 'complete'
        ? 100
        : stage === 'verifying'
        ? 99
        : effectiveTotal > 0
        ? Math.min(98, Math.round((loadedBytes / effectiveTotal) * 100))
        : 50;
    const remaining = Math.max(0, effectiveTotal - loadedBytes);
    const etaSec = smoothedBps > 0 ? remaining / smoothedBps : 0;

    onProgress({
      percent,
      loadedBytes,
      totalBytes: effectiveTotal,
      speedBps: smoothedBps,
      etaSec,
      stage,
    });
  };

  async function readStreamIntoChunks(
    body: ReadableStream<Uint8Array>,
    onDelta: (delta: number) => void
  ): Promise<Uint8Array[]> {
    const reader = body.getReader();
    const parts: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        parts.push(value);
        onDelta(value.byteLength);
      }
    }
    return parts;
  }

  try {
    const PARALLEL_THRESHOLD = 2 * 1024 * 1024; // Parallelize anything > 2 MB
    const RANGE_CHUNK_SIZE =
      fallbackTotalBytes > 24 * 1024 * 1024 ? 4 * 1024 * 1024 : 2 * 1024 * 1024;

    if (fallbackTotalBytes > PARALLEL_THRESHOLD) {
      const totalParts = Math.ceil(fallbackTotalBytes / RANGE_CHUNK_SIZE);
      const partLoaded = new Float64Array(totalParts);
      const partBlobs: Blob[] = new Array(totalParts);
      const activeAborts = new Set<AbortController>();
      const onUserAbort = () => {
        for (const c of activeAborts) {
          c.abort();
        }
      };
      signal?.addEventListener('abort', onUserAbort, { once: true });

      let handledBySingleStream = false;
      let singleStreamResult: ModDownloadResult | null = null;
      let detectedContentType = 'application/octet-stream';

      const reportParallel = (force = false) => {
        if (handledBySingleStream) return;
        let sum = 0;
        for (let i = 0; i < totalParts; i++) sum += partLoaded[i];
        emitSample(sum, fallbackTotalBytes, 'downloading', force);
      };

      let nextPart = 0;
      const CONCURRENCY = Math.min(6, totalParts);

      const worker = async () => {
        while (true) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          if (handledBySingleStream) break;
          const idx = nextPart++;
          if (idx >= totalParts) break;

          const start = idx * RANGE_CHUNK_SIZE;
          const end = Math.min(fallbackTotalBytes - 1, start + RANGE_CHUNK_SIZE - 1);

          let donePart = false;
          let lastErr: unknown = null;

          for (let attempt = 0; attempt < 2 && !donePart; attempt++) {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            if (handledBySingleStream) return;
            const reqAbort = new AbortController();
            activeAborts.add(reqAbort);
            try {
              const r = await fetch(url, {
                headers: { Range: `bytes=${start}-${end}` },
                signal: reqAbort.signal,
              });

              if (!r.ok) {
                const errJson = (await r.json().catch(() => ({}))) as { error?: string };
                throw new Error(errJson.error || `Download failed (${r.status}).`);
              }

              const contentType = r.headers.get('Content-Type') || 'application/octet-stream';
              detectedContentType = contentType;

              if (r.status === 200 && r.body) {
                // Proxy returned full 200 OK instead of 206 Range: let this stream finish and abort only siblings
                if (!handledBySingleStream) {
                  handledBySingleStream = true;
                  for (const c of activeAborts) {
                    if (c !== reqAbort) c.abort();
                  }
                  const headerLen = Number(r.headers.get('Content-Length') || '0');
                  const effectiveTotal = headerLen > 0 ? headerLen : Math.max(0, fallbackTotalBytes);
                  let loadedBytes = 0;
                  const parts = await readStreamIntoChunks(r.body, (delta) => {
                    loadedBytes += delta;
                    emitSample(loadedBytes, effectiveTotal, 'downloading', false);
                  });
                  emitSample(loadedBytes, effectiveTotal, 'verifying', true);
                  const blob = new Blob(parts as BlobPart[], { type: contentType });
                  emitSample(blob.size, blob.size, 'complete', true);
                  singleStreamResult = { ok: true, blob, filename: fallbackFilename };
                }
                return;
              }

              if (!r.body) {
                throw new Error(`Segment ${idx} returned empty stream.`);
              }

              partLoaded[idx] = 0;
              const segParts = await readStreamIntoChunks(r.body, (delta) => {
                partLoaded[idx] += delta;
                reportParallel(false);
              });
              partBlobs[idx] = new Blob(segParts as BlobPart[], { type: contentType });
              reportParallel(true);
              donePart = true;
            } catch (err) {
              if (signal?.aborted) throw err;
              if (handledBySingleStream) return;
              lastErr = err;
            } finally {
              activeAborts.delete(reqAbort);
            }
          }

          if (!donePart && !handledBySingleStream) {
            throw lastErr instanceof Error ? lastErr : new Error(`Segment ${idx} download failed.`);
          }
        }
      };

      try {
        await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
      } finally {
        signal?.removeEventListener('abort', onUserAbort);
      }

      if (singleStreamResult) {
        return singleStreamResult;
      }

      emitSample(fallbackTotalBytes, fallbackTotalBytes, 'verifying', true);
      const finalBlob = new Blob(partBlobs, { type: detectedContentType });
      emitSample(finalBlob.size, finalBlob.size, 'complete', true);
      return { ok: true, blob: finalBlob, filename: fallbackFilename };
    }

    const collectedChunks: Uint8Array[] = [...initialChunks];
    const fetchHeaders: Record<string, string> = {};
    if (startOffset > 0) {
      fetchHeaders['Range'] = `bytes=${startOffset}-${fallbackTotalBytes > 0 ? fallbackTotalBytes - 1 : ''}`;
    }

    const res = await fetch(url, { headers: fetchHeaders, signal });
    if (!res.ok && res.status !== 206) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: errJson.error || `Download failed (${res.status}).`, collectedChunks };
    }

    const headerLen = Number(res.headers.get('Content-Length') || '0');
    const totalBytes = headerLen > 0 ? headerLen + (res.status === 206 ? startOffset : 0) : Math.max(0, fallbackTotalBytes);
    const contentType = res.headers.get('Content-Type') || 'application/octet-stream';

    if (!res.body) {
      const blob = await res.blob();
      const finalBlob = new Blob([...initialChunks, new Uint8Array(await blob.arrayBuffer())] as any[], { type: contentType });
      onProgress({
        percent: 100,
        loadedBytes: finalBlob.size,
        totalBytes: finalBlob.size,
        speedBps: smoothedBps,
        etaSec: 0,
        stage: 'complete',
      });
      return { ok: true, blob: finalBlob, filename: fallbackFilename, collectedChunks };
    }

    let currentLoaded = startOffset;
    const reader = res.body.getReader();
    while (true) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        collectedChunks.push(value);
        currentLoaded += value.byteLength;
        emitSample(currentLoaded, totalBytes, 'downloading', false);
      }
    }

    if (signal?.aborted) {
      return { ok: false, aborted: true, error: 'Download cancelled.', collectedChunks };
    }

    emitSample(currentLoaded, Math.max(totalBytes, currentLoaded), 'verifying', true);
    const finalBlob = new Blob(collectedChunks as any[], { type: contentType });
    emitSample(finalBlob.size, finalBlob.size, 'complete', true);

    return { ok: true, blob: finalBlob, filename: fallbackFilename, collectedChunks };
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return { ok: false, aborted: true, error: 'Download cancelled.' };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error during download.',
    };
  }
}
