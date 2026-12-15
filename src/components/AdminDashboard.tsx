import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Box,
  Check,
  Crown,
  Download,
  Edit3,
  Eye,
  FileArchive,
  Heart,
  Link as LinkIcon,
  LogOut,
  Plus,
  PlusCircle,
  RefreshCw,
  Search,
  Star,
  Store,
  Tag,
  Terminal,
  Trash2,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  CategoryItem,
  ModBadge,
  ModItem,
  SiteSettings,
  StatsData,
  UserDevice,
  ZipPackageMeta,
} from '../types/mod';
import {
  clearLogsApi,
  deleteModApi,
  fetchMods,
  fetchSettings,
  fetchStats,
  fetchUsers,
  saveModApi,
  saveSettingsApi,
  syncOfflineModsToServer,
  toggleModDownloadApi,
  updateModPackageApi,
} from '../services/api';
import type { OfflineSyncProgress, ZipUploadProgress } from '../services/api';
import {
  deriveModTitleFromZipName,
  getFlagEmoji,
  isOwnerDevice,
  isSafeHttpUrl,
  normalizeExternalDownloadUrl,
  validateModInput,
} from '../utils/modUtils';
import { isLocalOfflinePackage } from '../utils/offlineStore';
import { AnimatedNumber } from './AnimatedNumber';
import { RealOnlineTerminal } from './RealOnlineTerminal';
import { ZipUploader } from './ZipUploader';

interface AdminDashboardProps {
  token: string;
  onLogout: () => void;
  onBackToStore: () => void;
  onOpenOwner: () => void;
  onModsChanged: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

function compressImageToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (e) => {
      const img = new Image();
      img.src = String(e.target?.result || '');
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        const maxDim = 800;
        if (width > height && width > maxDim) {
          height *= maxDim / width;
          width = maxDim;
        } else if (height > maxDim) {
          width *= maxDim / height;
          height = maxDim;
        }
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d')?.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.65));
      };
      img.onerror = reject;
    };
    reader.onerror = reject;
  });
}

export function AdminDashboard({
  token,
  onLogout,
  onBackToStore,
  onOpenOwner,
  onModsChanged,
  onNotify,
}: AdminDashboardProps) {
  const [stats, setStats] = useState<StatsData>({
    visits: 0,
    global_downloads: 0,
    global_loves: 0,
    global_ratings: 0,
    total_users: 0,
    mods: {},
    logs: [],
  });
  const [mods, setMods] = useState<ModItem[]>([]);
  const [settings, setSettings] = useState<SiteSettings | null>(null);

  // Users Overlay
  const [usersOpen, setUsersOpen] = useState(false);
  const [users, setUsers] = useState<UserDevice[]>([]);
  const [userSearch, setUserSearch] = useState('');

  // Categories
  const [newCatName, setNewCatName] = useState('');
  const [newCatIcon, setNewCatIcon] = useState('fa-car');
  const [editingCatIdx, setEditingCatIdx] = useState<number | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [editCatIcon, setEditCatIcon] = useState('fa-car');

  // Mod Form
  const [editId, setEditId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [game, setGame] = useState('');
  const [category, setCategory] = useState('');
  const [desc, setDesc] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [author, setAuthor] = useState('Loch');
  const [version, setVersion] = useState('1.0');
  const [size, setSize] = useState('15MB');
  const [badge, setBadge] = useState<ModBadge>('NEW');
  const [featuresText, setFeaturesText] = useState('');
  const [youtubeUrl, setYoutubeUrl] = useState('');

  // Download Source: .zip/.apk/.lua upload (+ optional Links Mediafire) OR standalone URL
  const [sourceMode, setSourceMode] = useState<'zip' | 'url'>('zip');
  const [zipFile, setZipFile] = useState<ZipPackageMeta | null>(null);
  const [mediafireUrl, setMediafireUrl] = useState('');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [uploadingPackage, setUploadingPackage] = useState(false);
  const [autoUpdatingPackage, setAutoUpdatingPackage] = useState(false);
  const [editingIsLocalMod, setEditingIsLocalMod] = useState(false);
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [disableDownload, setDisableDownload] = useState(false);
  const [togglingModId, setTogglingModId] = useState<number | null>(null);
  const [savingMod, setSavingMod] = useState(false);
  const [saveUploadProgress, setSaveUploadProgress] = useState<ZipUploadProgress | null>(null);
  const [syncingOffline, setSyncingOffline] = useState(false);
  const [syncProgressInfo, setSyncProgressInfo] = useState<OfflineSyncProgress | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Confirm delete modal
  const [pendingDeleteMod, setPendingDeleteMod] = useState<ModItem | null>(null);

  const offlineStagedMods = useMemo(
    () => mods.filter((m) => isLocalOfflinePackage(m.zipFile?.storedName)),
    [mods]
  );

  async function handlePublishOfflineMods(manual = false) {
    setSyncingOffline(true);
    const res = await syncOfflineModsToServer(token, (info) => {
      setSyncProgressInfo(info);
    });
    setSyncingOffline(false);
    setSyncProgressInfo(null);
    if (res.syncedCount > 0) {
      await refreshAll();
      onModsChanged();
      onNotify('success', `Published ${res.syncedCount} offline mod(s) live to all phones!`);
    } else if (manual && res.failedCount > 0) {
      onNotify('error', res.lastError || 'Could not publish offline mod(s). Check your internet connection.');
    }
  }

  async function refreshAll() {
    const [sRes, mRes, cfgRes] = await Promise.allSettled([
      fetchStats(),
      fetchMods(),
      fetchSettings(),
    ]);
    if (sRes.status === 'fulfilled') setStats(sRes.value);
    if (mRes.status === 'fulfilled') setMods(mRes.value);
    if (cfgRes.status === 'fulfilled') {
      const cfg = cfgRes.value;
      setSettings(cfg);
      setCategory((prev) => prev || cfg.categories[0]?.id || 'action');
    }
  }

  useEffect(() => {
    void refreshAll();
    void handlePublishOfflineMods(false);
    const handleOnline = () => {
      void handlePublishOfflineMods(false);
    };
    window.addEventListener('online', handleOnline);
    const timer = window.setInterval(() => {
      void fetchStats().then(setStats).catch(() => {});
    }, 5000);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.clearInterval(timer);
    };
  }, [token]);

  useEffect(() => {
    if (!usersOpen) return;
    const load = () => fetchUsers(token).then(setUsers).catch(() => {});
    load();
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, [usersOpen, token]);

  function resetModForm() {
    setEditId(null);
    setTitle('');
    setGame('');
    setCategory(settings?.categories[0]?.id || 'action');
    setDesc('');
    setImages([]);
    setAuthor('Loch');
    setVersion('1.0');
    setSize('15MB');
    setBadge('NEW');
    setFeaturesText('');
    setYoutubeUrl('');
    setDisableDownload(false);
    setSourceMode('zip');
    setZipFile(null);
    setMediafireUrl('');
    setDownloadUrl('');
    setEditingIsLocalMod(false);
    setAutoUpdatingPackage(false);
    setFormError(null);
  }

  function startEditMod(mod: ModItem) {
    setEditId(mod.id);
    setTitle(mod.title);
    setGame(mod.game);
    setCategory(mod.category || settings?.categories[0]?.id || 'action');
    setDesc(mod.desc);
    setImages(mod.images || []);
    setModEditingSource(mod);
    setAuthor(mod.author || 'Loch');
    setVersion(mod.version || '1.0');
    setSize(mod.size || '15MB');
    setBadge(mod.badge || 'NEW');
    setFeaturesText((mod.features || []).join('\n'));
    setYoutubeUrl(mod.youtubeUrl || '');
    setDisableDownload(Boolean(mod.disableDownload));
    setFormError(null);
    document.getElementById('add-mod-section')?.scrollIntoView({ behavior: 'smooth' });
  }

  function setModEditingSource(mod: ModItem) {
    if (mod.zipFile) {
      setSourceMode('zip');
      setZipFile(mod.zipFile);
      setMediafireUrl(mod.mediafireUrl || '');
      setDownloadUrl('');
      setEditingIsLocalMod(isLocalOfflinePackage(mod.zipFile?.storedName));
    } else {
      setSourceMode('url');
      setZipFile(null);
      setMediafireUrl('');
      setDownloadUrl(mod.downloadUrl || mod.mediafireUrl || '');
      setEditingIsLocalMod(false);
    }
  }

  async function handleZipPackageChange(uploaded: ZipPackageMeta | null) {
    setFormError(null);
    setZipFile(uploaded);
    if (!uploaded) return;

    setSize(uploaded.sizeFormatted);
    if (!title.trim()) {
      setTitle(deriveModTitleFromZipName(uploaded.originalName));
    }

    if (editId !== null) {
      setAutoUpdatingPackage(true);
      const patchRes = await updateModPackageApi(token, editId, uploaded, uploaded.sizeFormatted, 'primary');
      setAutoUpdatingPackage(false);

      if (!patchRes.ok || !patchRes.mod) {
        setFormError(patchRes.error || 'Failed to update uploaded file into this mod.');
        onNotify('error', patchRes.error || 'Failed to update mod file.');
        return;
      }

      const updatedMod = patchRes.mod;
      const finalPkg = updatedMod.zipFile ?? uploaded;
      setZipFile(finalPkg);
      setEditingIsLocalMod(isLocalOfflinePackage(finalPkg.storedName));
      setSize(updatedMod.size || uploaded.sizeFormatted);
      setMods((prev) => prev.map((m) => (m.id === updatedMod.id ? updatedMod : m)));
      onModsChanged();
      onNotify(
        'success',
        `Updated "${updatedMod.title}" with ${uploaded.originalName} immediately!`
      );
    }
  }

  async function handleSaveMod(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (uploadingPackage || autoUpdatingPackage) {
      setFormError('Please wait for the file upload & sync to complete.');
      return;
    }

    const activeZip = sourceMode === 'zip' ? zipFile : null;
    const normalizedMediafire = normalizeExternalDownloadUrl(mediafireUrl);
    const activeUrl =
      sourceMode === 'url' ? normalizeExternalDownloadUrl(downloadUrl) : '';

    if (sourceMode === 'zip' && normalizedMediafire && !isSafeHttpUrl(normalizedMediafire)) {
      setFormError('Links Mediafire must be a valid https:// or http:// URL.');
      return;
    }

    const activeMediafireUrl =
      sourceMode === 'zip'
        ? normalizedMediafire
        : /mediafire\.com/i.test(activeUrl)
        ? activeUrl
        : '';

    const check = validateModInput({
      title,
      game,
      category,
      desc,
      downloadUrl: activeUrl || activeMediafireUrl,
      hasZipFile: Boolean(activeZip),
      youtubeUrl,
    });

    if (!check.ok) {
      setFormError(check.error || 'Please check required mod fields.');
      return;
    }

    setSavingMod(true);
    setSaveUploadProgress(null);
    const features = featuresText
      .split('\n')
      .map((f) => f.trim())
      .filter(Boolean);

    const res = await saveModApi(
      token,
      {
        id: editId ?? undefined,
        title: title.trim(),
        game: game.trim(),
        category,
        desc: desc.trim(),
        images,
        author: author.trim() || 'Loch',
        version: version.trim() || '1.0',
        size: size.trim() || (activeZip ? activeZip.sizeFormatted : '15MB'),
        badge,
        features,
        youtubeUrl: youtubeUrl.trim(),
        downloadUrl: activeUrl,
        mediafireUrl: activeMediafireUrl,
        zipFile: activeZip,
        extraZipFile: null,
        disableDownload,
      },
      (progress) => {
        setSaveUploadProgress(progress);
      }
    );
    setSavingMod(false);
    setSaveUploadProgress(null);

    if (!res.ok) {
      setFormError(res.error || 'Failed to save mod.');
      return;
    }

    if (res.savedOfflineOnly) {
      onNotify(
        'error',
        'No internet connection — saved offline on this phone only. Reconnect to publish to all phones.'
      );
    } else {
      onNotify('success', editId ? 'Mod updated & live on all phones!' : 'Mod published live on all phones!');
    }
    resetModForm();
    await refreshAll();
    onModsChanged();
  }

  async function confirmDeleteMod() {
    if (!pendingDeleteMod) return;
    const target = pendingDeleteMod;
    setPendingDeleteMod(null);

    const res = await deleteModApi(token, target.id);
    if (res.ok) {
      onNotify('success', `Deleted "${target.title}"`);
      if (editId === target.id) resetModForm();
      await refreshAll();
      onModsChanged();
    } else {
      onNotify('error', res.error || 'Failed to delete mod.');
    }
  }

  async function handleToggleModDownload(mod: ModItem) {
    if (togglingModId === mod.id) return;
    setTogglingModId(mod.id);
    const res = await toggleModDownloadApi(token, mod);
    setTogglingModId(null);

    if (res.ok && res.mod) {
      const updated = res.mod;
      setMods((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      if (editId === updated.id) {
        setDisableDownload(Boolean(updated.disableDownload));
      }
      onNotify(
        'success',
        updated.disableDownload
          ? `Disabled download for "${updated.title}"`
          : `Enabled download for "${updated.title}"`
      );
      onModsChanged();
    } else {
      onNotify('error', res.error || 'Failed to update download status.');
    }
  }

  async function handleAddCategory() {
    const trimmed = newCatName.trim();
    if (!trimmed || !settings) return;
    const nextCats: CategoryItem[] = [
      ...settings.categories,
      {
        id: `${trimmed.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}`,
        name: trimmed,
        icon: newCatIcon,
      },
    ];
    const res = await saveSettingsApi(token, { categories: nextCats });
    if (res.ok && res.settings) {
      setSettings(res.settings);
      setNewCatName('');
      onModsChanged();
      onNotify('success', `Added category "${trimmed}"`);
    }
  }

  async function handleSaveCategoryEdit(idx: number) {
    if (!settings || !editCatName.trim()) return;
    const nextCats = settings.categories.map((c, i) =>
      i === idx ? { ...c, name: editCatName.trim(), icon: editCatIcon } : c
    );
    const res = await saveSettingsApi(token, { categories: nextCats });
    if (res.ok && res.settings) {
      setSettings(res.settings);
      setEditingCatIdx(null);
      onModsChanged();
    }
  }

  async function handleDeleteCategory(idx: number) {
    if (!settings) return;
    const nextCats = settings.categories.filter((_, i) => i !== idx);
    const res = await saveSettingsApi(token, { categories: nextCats });
    if (res.ok && res.settings) {
      setSettings(res.settings);
      onModsChanged();
    }
  }

  async function handleClearLogs() {
    const ok = await clearLogsApi(token);
    if (ok) {
      setStats((prev) => ({ ...prev, logs: [] }));
      onNotify('success', 'Activity logs cleared.');
    }
  }

  const filteredUsers = useMemo(() => {
    const q = userSearch.toLowerCase();
    const list = users.filter((u) => {
      return (
        !q ||
        u.name.toLowerCase().includes(q) ||
        u.device.toLowerCase().includes(q) ||
        u.country.toLowerCase().includes(q) ||
        u.deviceId.toLowerCase().includes(q)
      );
    });

    return list
      .map((u) => {
        const isOwner = isOwnerDevice(u);
        return {
          ...u,
          displayName: isOwner ? 'Owner' : u.name,
          isOwner,
        };
      })
      .sort((a, b) => {
        if (a.isOwner && !b.isOwner) return -1;
        if (!a.isOwner && b.isOwner) return 1;
        return 0;
      });
  }, [users, userSearch]);

  return (
    <div className="terminal-grid-bg min-h-screen bg-[var(--bg-color)] px-4 py-6 text-[var(--text-main)]">
      <div className="mx-auto max-w-5xl">
        {/* Terminal Header */}
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--nav-bg)] px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-red-500/40 bg-red-950/35">
              <Terminal className="h-4.5 w-4.5 text-[var(--primary)]" />
            </div>
            <div>
              <p className="font-mono-tabular text-[10px] font-semibold tracking-widest text-red-400 uppercase">
                LMOD // ADMIN TERMINAL
              </p>
              <h1 className="font-display text-xl font-bold leading-tight tracking-tight">
                Admin Control
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setUsersOpen(true)}
              className="flex min-h-9 items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Users className="h-3.5 w-3.5" />
              <span className="font-mono-tabular">Users ({stats.total_users})</span>
            </button>

            <button
              type="button"
              onClick={onOpenOwner}
              className="flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 py-1.5 text-xs font-bold text-red-400 transition hover:border-[var(--primary)] hover:text-red-300 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Crown className="h-3.5 w-3.5" />
              <span>Owner Panel</span>
            </button>

            <button
              type="button"
              onClick={onBackToStore}
              className="flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card-bg)] px-3.5 py-1.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Store className="h-3.5 w-3.5" />
              <span>Storefront</span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="flex min-h-9 items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-950/30 px-3.5 py-1.5 text-xs font-bold text-red-400 transition hover:bg-[var(--danger)] hover:text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        {/* 6 Live Stat Cards */}
        <div className="mb-6 grid grid-cols-2 gap-3.5 sm:grid-cols-3">
          {[
            { label: 'Total Visits', val: stats.visits, Icon: Eye },
            { label: 'Total Downloads', val: stats.global_downloads, Icon: Download },
            { label: 'Total Loves', val: stats.global_loves, Icon: Heart },
            { label: 'Total Ratings', val: stats.global_ratings, Icon: Star },
            { label: 'Total Mods', val: mods.length, Icon: Box },
            { label: 'Total Users', val: stats.total_users, Icon: Users },
          ].map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--card-bg)] px-4 py-3.5 transition hover:border-[var(--border-strong)]"
            >
              <div>
                <p className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                  {item.label}
                </p>
                <div className="font-mono-tabular mt-1 text-2xl font-bold text-[var(--text-main)]">
                  <AnimatedNumber value={item.val} />
                </div>
              </div>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-red-500/25 bg-red-950/25">
                <item.Icon className="h-4.5 w-4.5 text-[var(--primary)]" />
              </div>
            </div>
          ))}
        </div>

        {/* Real Online Terminal */}
        <div className="mb-6">
          <RealOnlineTerminal
            mode="embedded"
            onOpenOwner={onOpenOwner}
            titleLabel="ADMIN // REAL ONLINE TERMINAL"
          />
        </div>

        {/* Live Activity */}
        <section className="mb-6 rounded-xl border border-[var(--border)] bg-[var(--card-bg)] p-5">
          <div className="mb-3.5 flex items-center justify-between border-b border-[var(--border)] pb-3">
            <h2 className="font-display flex items-center gap-2 text-base font-bold">
              <Activity className="h-4 w-4 text-[var(--primary)]" />
              Live Activity Log
            </h2>
            <button
              type="button"
              onClick={handleClearLogs}
              className="flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-950/30 px-3 py-1.5 text-xs font-semibold text-red-400 transition hover:bg-[var(--danger)] hover:text-white cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          </div>
          <div className="max-h-52 space-y-1.5 overflow-y-auto text-xs">
            {stats.logs.length === 0 ? (
              <p className="py-4 text-center text-[var(--text-muted)]">No activity recorded yet.</p>
            ) : (
              stats.logs.map((log, i) => (
                <div
                  key={i}
                  className="flex items-center gap-3 border-b border-[var(--border)]/60 py-1.5 last:border-b-0"
                >
                  <span className="font-mono-tabular min-w-16 text-[11px] text-[var(--text-muted)]">
                    {log.time}
                  </span>
                  <span className="font-mono-tabular rounded border border-red-500/30 bg-red-950/30 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-400">
                    {log.type}
                  </span>
                  <span className="truncate text-[var(--text-main)]">{log.msg}</span>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Manage Categories */}
        <section className="mb-6 rounded-xl border border-[var(--border)] bg-[var(--card-bg)] p-5">
          <h2 className="font-display mb-3.5 flex items-center gap-2 text-base font-bold">
            <Tag className="h-4 w-4 text-[var(--primary)]" />
            Manage Categories
          </h2>

          <div className="mb-3 space-y-2">
            {(settings?.categories || []).map((cat, idx) =>
              editingCatIdx === idx ? (
                <div
                  key={cat.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--primary)] bg-[var(--bg-color)] p-2.5"
                >
                  <input
                    type="text"
                    value={editCatName}
                    onChange={(e) => setEditCatName(e.target.value)}
                    aria-label="Edit category name"
                    className="min-w-36 flex-1 rounded-md border border-[var(--border)] bg-[var(--card-bg)] px-3 py-1.5 text-xs outline-none focus:border-[var(--primary)]"
                  />
                  <select
                    value={editCatIcon}
                    onChange={(e) => setEditCatIcon(e.target.value)}
                    aria-label="Edit category icon"
                    className="rounded-md border border-[var(--border)] bg-[var(--card-bg)] px-2.5 py-1.5 text-xs outline-none"
                  >
                    <option value="fa-bolt">Action</option>
                    <option value="fa-car">Racing</option>
                    <option value="fa-dragon">RPG/Fantasy</option>
                    <option value="fa-gun">Shooter</option>
                    <option value="fa-puzzle-piece">Puzzle</option>
                    <option value="fa-ghost">Horror</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => handleSaveCategoryEdit(idx)}
                    className="flex items-center gap-1 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-bold text-white hover:bg-[var(--primary-hover)] cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingCatIdx(null)}
                    className="flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                </div>
              ) : (
                <div
                  key={cat.id}
                  className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3.5 py-2.5"
                >
                  <span className="text-sm font-semibold">{cat.name}</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      aria-label={`Edit category ${cat.name}`}
                      onClick={() => {
                        setEditingCatIdx(idx);
                        setEditCatName(cat.name);
                        setEditCatIcon(cat.icon);
                      }}
                      className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-red-400 hover:border-[var(--primary)] cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete category ${cat.name}`}
                      onClick={() => handleDeleteCategory(idx)}
                      className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--danger)] text-white hover:bg-red-600 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="Category Name (e.g. Survival)"
              aria-label="New category name"
              className="min-w-44 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-xs outline-none focus:border-[var(--primary)]"
            />
            <select
              value={newCatIcon}
              onChange={(e) => setNewCatIcon(e.target.value)}
              aria-label="New category icon"
              className="rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-xs outline-none"
            >
              <option value="fa-car">Car (Racing)</option>
              <option value="fa-gun">Gun (Shooter)</option>
              <option value="fa-puzzle-piece">Puzzle</option>
              <option value="fa-futbol">Sports</option>
              <option value="fa-dragon">RPG/Fantasy</option>
              <option value="fa-ghost">Horror</option>
              <option value="fa-bolt">Action</option>
            </select>
            <button
              type="button"
              onClick={handleAddCategory}
              className="flex items-center gap-1 rounded-lg bg-[var(--primary)] px-4 py-2 text-xs font-bold text-white hover:bg-[var(--primary-hover)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </div>
        </section>

        {/* Add / Edit Mod + Upload .zip */}
        <section
          id="add-mod-section"
          className="rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-5"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display flex items-center gap-2 text-lg font-bold">
              <PlusCircle className="h-5 w-5 text-[var(--primary)]" />
              {editId ? 'Edit Mod & Package (.zip / .apk / .lua)' : 'Add Mod & Upload (.zip / .apk / .lua)'}
            </h2>
            {editId && (
              <button
                type="button"
                onClick={resetModForm}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] hover:border-[var(--primary)] cursor-pointer"
              >
                New Mod Mode
              </button>
            )}
          </div>

          {editId && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-950/25 px-3.5 py-2.5 text-xs">
              <div className="min-w-0">
                <span className="font-mono-tabular font-bold uppercase tracking-wider text-red-400">
                  EDITING MOD #{editId}
                </span>
                <p className="truncate font-semibold text-[var(--text-main)]">
                  {title || 'Selected Mod'} — Upload/Replace .zip, .apk, or .lua below to update immediately
                </p>
              </div>
              <button
                type="button"
                onClick={resetModForm}
                className="shrink-0 rounded-md border border-red-500/40 bg-black/30 px-2.5 py-1 text-[11px] font-bold text-red-300 hover:bg-red-600 hover:text-white cursor-pointer"
              >
                Cancel Edit
              </button>
            </div>
          )}

          <form
            onSubmit={handleSaveMod}
            className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--bg-color)]/60 p-4"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="mod-title" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Mod Title
                </label>
                <input
                  id="mod-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Ultra Mod Pack v3.0"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>

              <div>
                <label htmlFor="mod-game" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Game Name
                </label>
                <input
                  id="mod-game"
                  type="text"
                  required
                  value={game}
                  onChange={(e) => setGame(e.target.value)}
                  placeholder="e.g. Dude Theft Wars"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="mod-category"
                  className="mb-1 block text-xs text-[var(--text-muted)]"
                >
                  Category
                </label>
                <select
                  id="mod-category"
                  required
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                >
                  {category &&
                    !(settings?.categories || []).some((c) => c.id === category) && (
                      <option value={category}>{category}</option>
                    )}
                  {(settings?.categories || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="mod-badge" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Badge
                </label>
                <select
                  id="mod-badge"
                  value={badge}
                  onChange={(e) => setBadge(e.target.value as ModBadge)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                >
                  <option value="NEW">NEW</option>
                  <option value="FEATURED">FEATURED</option>
                  <option value="TRENDING">TRENDING</option>
                  <option value="POPULAR">POPULAR</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="mod-desc" className="mb-1 block text-xs text-[var(--text-muted)]">
                Description
              </label>
              <textarea
                id="mod-desc"
                required
                rows={3}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="Short description of features and installation notes..."
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>

            {/* DOWNLOAD PACKAGE SECTION */}
            <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono-tabular text-xs font-bold tracking-wide text-[var(--text-main)] uppercase">
                  Download Package Source
                </span>
                <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--bg-color)] p-1">
                  <button
                    type="button"
                    onClick={() => setSourceMode('zip')}
                    className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                      sourceMode === 'zip'
                        ? 'bg-[var(--primary)] text-white'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <FileArchive className="h-3.5 w-3.5" />
                    Upload .zip / .apk / .lua
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceMode('url')}
                    className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                      sourceMode === 'url'
                        ? 'bg-[var(--primary)] text-white'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <LinkIcon className="h-3.5 w-3.5" />
                    Links Mediafire / URL
                  </button>
                </div>
              </div>

              {sourceMode === 'zip' ? (
                <div className="space-y-4">
                  <ZipUploader
                    token={token}
                    value={zipFile}
                    isEditingExisting={editId !== null}
                    autoUpdating={autoUpdatingPackage}
                    localOnly={isOfflineMode}
                    onLocalOnlyChange={setIsOfflineMode}
                    forceLocalMode={isOfflineMode}
                    onUploadingChange={setUploadingPackage}
                    onChange={(uploaded) => {
                      void handleZipPackageChange(uploaded);
                    }}
                  />

                  <div className="rounded-lg border border-sky-500/35 bg-sky-950/15 p-3.5">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="mod-mediafire-url"
                        className="font-mono-tabular flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-sky-400 uppercase"
                      >
                        <LinkIcon className="h-3.5 w-3.5" />
                        + Links Mediafire (Optional alongside File)
                      </label>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        Optional — lets users choose File Download or MediaFire
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        id="mod-mediafire-url"
                        type="url"
                        value={mediafireUrl}
                        onChange={(e) => setMediafireUrl(e.target.value)}
                        placeholder="https://www.mediafire.com/file/..."
                        aria-label="Links Mediafire URL"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-sky-500"
                      />
                      {mediafireUrl.trim() && (
                        <button
                          type="button"
                          onClick={() => setMediafireUrl('')}
                          aria-label="Clear MediaFire link"
                          className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-2.5 py-2.5 text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="mod-url"
                    className="mb-1 block text-xs text-[var(--text-muted)]"
                  >
                    Links Mediafire / External Download Link
                  </label>
                  <input
                    id="mod-url"
                    type="url"
                    value={downloadUrl}
                    onChange={(e) => setDownloadUrl(e.target.value)}
                    placeholder="https://www.mediafire.com/file/..."
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                  />
                </div>
              )}
            </div>

            <div>
              <label htmlFor="mod-img-file" className="mb-1 block text-xs text-[var(--text-muted)]">
                Preview Images (Optional)
              </label>
              {images.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {images.map((src, idx) => (
                    <div
                      key={idx}
                      className="relative h-16 w-16 overflow-hidden rounded-lg border border-[var(--border)]"
                    >
                      <img
                        src={src}
                        alt="Mod preview"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                      <button
                        type="button"
                        aria-label={`Remove preview image ${idx + 1}`}
                        onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                        className="absolute top-0 right-0 flex h-5 w-5 items-center justify-center rounded-bl-lg bg-[var(--danger)] text-white cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <input
                id="mod-img-file"
                type="file"
                accept="image/*"
                multiple
                onChange={async (e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = '';
                  const compressed = await Promise.all(
                    files.map((f) => compressImageToBase64(f).catch(() => null))
                  );
                  const valid = compressed.filter((b): b is string => Boolean(b));
                  if (valid.length > 0) {
                    setImages((prev) => [...prev, ...valid]);
                  }
                }}
                className="w-full rounded-lg border border-dashed border-[var(--border)] bg-[var(--bg-color)] p-3 text-xs text-[var(--text-muted)]"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor="mod-author" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Author
                </label>
                <input
                  id="mod-author"
                  type="text"
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
              <div>
                <label htmlFor="mod-version" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Version
                </label>
                <input
                  id="mod-version"
                  type="text"
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
              <div>
                <label htmlFor="mod-size" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Size
                </label>
                <input
                  id="mod-size"
                  type="text"
                  value={size}
                  onChange={(e) => setSize(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="mod-features"
                  className="mb-1 block text-xs text-[var(--text-muted)]"
                >
                  Features (One per line)
                </label>
                <textarea
                  id="mod-features"
                  rows={2}
                  value={featuresText}
                  onChange={(e) => setFeaturesText(e.target.value)}
                  placeholder="Unlimited Coins&#10;120 FPS Unlocked"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
              <div>
                <label
                  htmlFor="mod-youtube"
                  className="mb-1 block text-xs text-[var(--text-muted)]"
                >
                  YouTube Video Link (Optional)
                </label>
                <input
                  id="mod-youtube"
                  type="url"
                  value={youtubeUrl}
                  onChange={(e) => setYoutubeUrl(e.target.value)}
                  placeholder="https://youtube.com/watch?v=..."
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-400"
              >
                {formError}
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="submit"
                disabled={savingMod || uploadingPackage || autoUpdatingPackage}
                className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-[var(--primary)] py-3 text-sm font-bold text-white transition hover:bg-[var(--primary-hover)] disabled:opacity-60 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                {uploadingPackage
                  ? 'Uploading File...'
                  : autoUpdatingPackage
                  ? 'Updating Mod...'
                  : savingMod
                  ? saveUploadProgress
                    ? `Publishing to Server (${saveUploadProgress.percent}%)...`
                    : 'Publishing Live...'
                  : editId
                  ? 'Save Changes'
                  : 'Add Mod'}
              </button>
              {editId && (
                <button
                  type="button"
                  onClick={resetModForm}
                  className="min-h-11 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-5 py-3 text-sm font-semibold text-[var(--text-main)] hover:border-[var(--primary)] cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>
          </form>

          {offlineStagedMods.length > 0 && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/50 bg-amber-950/30 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-xs font-bold text-amber-300">
                  <WifiOff className="h-4 w-4 shrink-0" />
                  <span>
                    {offlineStagedMods.length} Offline Mod(s) Saved Only on This Phone (Not visible on other phones yet)
                  </span>
                </p>
                {syncingOffline && syncProgressInfo && (
                  <p className="font-mono-tabular mt-1 text-[11px] text-amber-200/90">
                    Publishing {syncProgressInfo.index}/{syncProgressInfo.total}: {syncProgressInfo.currentTitle}
                    {syncProgressInfo.uploadProgress ? ` (${syncProgressInfo.uploadProgress.percent}%)` : '...'}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handlePublishOfflineMods(true)}
                disabled={syncingOffline}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-black transition hover:bg-amber-400 disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncingOffline ? 'animate-spin' : ''}`} />
                {syncingOffline ? 'Publishing...' : 'Publish to All Phones'}
              </button>
            </div>
          )}

          {/* Existing Mods List */}
          <div className="mt-7 border-t border-[var(--border)] pt-5">
            <h3 className="font-display mb-3 flex items-center gap-2 text-sm font-bold text-red-400">
              <Edit3 className="h-4 w-4" />
              Manage Catalog ({mods.length})
            </h3>

            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--bg-color)]">
              {mods.length === 0 ? (
                <p className="p-4 text-center text-xs text-[var(--text-muted)]">No mods yet.</p>
              ) : (
                mods.map((mod) => {
                  const isModLocalOnly = isLocalOfflinePackage(mod.zipFile?.storedName);
                  return (
                  <div
                    key={mod.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-bold">{mod.title}</span>
                        {isModLocalOnly && (
                          <span className="font-mono-tabular inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                            <WifiOff className="h-2.5 w-2.5" />
                            OFFLINE DRAFT (THIS PHONE ONLY)
                          </span>
                        )}
                        {mod.disableDownload && (
                          <span className="font-mono-tabular inline-flex items-center rounded border border-red-500/50 bg-red-950/60 px-1.5 py-0.5 text-[10px] font-bold text-red-300">
                            DL DISABLED
                          </span>
                        )}
                        {mod.zipFile || mod.mediafireUrl ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {mod.zipFile && (
                              <span className="font-mono-tabular inline-flex items-center gap-1 rounded border border-red-500/35 bg-red-950/30 px-2 py-0.5 text-[10px] font-semibold text-red-400">
                                <FileArchive className="h-3 w-3" />
                                {mod.zipFile.originalName} ({mod.zipFile.sizeFormatted})
                              </span>
                            )}
                            {mod.mediafireUrl && (
                              <span className="font-mono-tabular inline-flex items-center gap-1 rounded border border-sky-500/35 bg-sky-950/30 px-2 py-0.5 text-[10px] font-semibold text-sky-400">
                                <LinkIcon className="h-3 w-3" />
                                Links Mediafire
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="font-mono-tabular inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                            <LinkIcon className="h-3 w-3" />
                            External URL
                          </span>
                        )}
                      </div>
                      <p className="font-mono-tabular mt-0.5 text-xs text-[var(--text-muted)]">
                        {mod.game} · v{mod.version} · {mod.size}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {mod.zipFile && !isModLocalOnly && (
                        <a
                          href={`/api/mods/${mod.id}/download`}
                          aria-label={`Download .zip for ${mod.title}`}
                          className={`flex h-9 w-9 items-center justify-center rounded-lg border ${
                            mod.disableDownload
                              ? 'border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text-muted)] opacity-50 pointer-events-none'
                              : 'border-red-500/35 bg-red-950/30 text-red-400 hover:bg-[var(--primary)] hover:text-white'
                          }`}
                        >
                          <Download className="h-4 w-4" />
                        </a>
                      )}
                      <label
                        title={
                          mod.disableDownload
                            ? `Enable Download for ${mod.title}`
                            : `Disable Download for ${mod.title}`
                        }
                        className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-2.5 text-[11px] font-bold transition hover:border-[var(--primary)]"
                      >
                        <span className={mod.disableDownload ? 'text-red-400' : 'text-emerald-400'}>
                          {mod.disableDownload ? 'OFF' : 'ON'}
                        </span>
                        <span className="relative inline-flex items-center">
                          <input
                            type="checkbox"
                            aria-label={`Disable Download for ${mod.title}`}
                            checked={Boolean(mod.disableDownload)}
                            disabled={togglingModId === mod.id}
                            onChange={() => void handleToggleModDownload(mod)}
                            className="peer sr-only"
                          />
                          <span className="h-5 w-9 rounded-full border border-[var(--border-strong)] bg-black/60 transition peer-checked:bg-[var(--primary)]" />
                          <span className="absolute left-0.5 h-3.5 w-3.5 rounded-full bg-white transition peer-checked:translate-x-4" />
                        </span>
                      </label>
                      <button
                        type="button"
                        aria-label={`Edit ${mod.title}`}
                        onClick={() => startEditMod(mod)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text-main)] hover:border-[var(--primary)] cursor-pointer"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${mod.title}`}
                        onClick={() => setPendingDeleteMod(mod)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--danger)] text-white hover:bg-red-600 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Users Overlay */}
      {usersOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Registered Users"
          className="terminal-grid-bg fixed inset-0 z-50 flex flex-col bg-[var(--bg-color)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--nav-bg)] px-5 py-4">
            <h2 className="font-display flex items-center gap-2 text-lg font-bold">
              <Users className="h-5 w-5 text-[var(--primary)]" />
              Registered Devices ({users.length})
            </h2>
            <button
              type="button"
              aria-label="Close users overlay"
              onClick={() => setUsersOpen(false)}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--card-bg)] hover:border-[var(--primary)] hover:text-red-400 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="border-b border-[var(--border)] bg-[var(--card-bg)] p-4">
            <div className="mx-auto flex max-w-xl items-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-color)] px-3 focus-within:border-[var(--primary)]">
              <Search className="h-4 w-4 text-[var(--text-muted)]" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search users by name, device, country..."
                aria-label="Search registered users"
                className="w-full bg-transparent px-3 py-2.5 text-sm outline-none"
              />
            </div>
          </div>

          <div className="mx-auto w-full max-w-3xl flex-1 space-y-3 overflow-y-auto p-5">
            {filteredUsers.length === 0 ? (
              <p className="py-10 text-center text-sm text-[var(--text-muted)]">
                No registered devices found.
              </p>
            ) : (
              filteredUsers.map((u: UserDevice & { isOwner?: boolean; displayName?: string }) => {
                const isOwner = u.isOwner;
                const displayName = u.displayName || u.name;
                return (
                  <div
                    key={u.id}
                    className={`rounded-xl border p-4 ${
                      isOwner
                        ? 'border-red-500/60 bg-red-950/25 shadow-md shadow-red-950/30 ring-1 ring-red-500/30'
                        : 'border-[var(--border)] bg-[var(--card-bg)]'
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isOwner && (
                          <span className="flex h-5 w-5 items-center justify-center rounded bg-red-600/30 border border-red-500/50 text-red-400">
                            <Crown className="h-3.5 w-3.5 shrink-0" />
                          </span>
                        )}
                        <strong className="truncate text-sm font-bold text-[var(--text-main)]">
                          {displayName}
                        </strong>
                        {isOwner && (
                          <span className="font-mono-tabular rounded bg-red-600 px-2 py-0.5 text-[10px] font-extrabold text-white uppercase tracking-wider shadow-sm">
                            OWNER
                          </span>
                        )}
                      </div>
                      <span
                        className={`font-mono-tabular text-[11px] font-semibold uppercase ${
                          u.isBlocked
                            ? 'text-red-400'
                            : u.online
                            ? 'text-emerald-400'
                            : 'text-[var(--text-muted)]'
                        }`}
                      >
                        {u.isBlocked ? 'Blocked' : u.online ? 'Online' : 'Offline'}
                      </span>
                    </div>
                    <div className="grid grid-cols-[90px_1fr] gap-y-1 text-xs">
                      <span className="text-[var(--text-muted)]">Country:</span>
                      <span>
                        {getFlagEmoji(u.country)} ({u.country})
                      </span>
                      <span className="text-[var(--text-muted)]">Device:</span>
                      <span>{u.device}</span>
                      <span className="text-[var(--text-muted)]">Version:</span>
                      <span className="font-mono-tabular">{u.version}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {pendingDeleteMod && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Delete Mod"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-6 text-center shadow-2xl">
            <Trash2 className="mx-auto mb-3 h-10 w-10 text-[var(--danger)]" />
            <h3 className="font-display mb-1 text-lg font-bold">Delete Mod?</h3>
            <p className="mb-5 text-xs text-[var(--text-muted)]">
              Are you sure you want to delete <strong>{pendingDeleteMod.title}</strong>? Any
              exclusive .zip package attached will also be removed.
            </p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setPendingDeleteMod(null)}
                className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] py-2.5 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteMod}
                className="flex-1 rounded-lg bg-[var(--danger)] py-2.5 text-xs font-bold text-white hover:bg-red-600 cursor-pointer"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
