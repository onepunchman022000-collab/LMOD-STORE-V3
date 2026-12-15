import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  Crown,
  Database,
  Download,
  Edit3,
  Eye,
  FileArchive,
  HardDrive,
  Link as LinkIcon,
  Loader2,
  LogOut,
  Minus,
  PenLine,
  Plus,
  PlusCircle,
  Power,
  RefreshCw,
  Save,
  Search,
  Shield,
  Store,
  Tag,
  Terminal,
  Trash2,
  Upload,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  CategoryItem,
  CommunityLink,
  HealthStatusResponse,
  ModBadge,
  ModItem,
  SiteSettings,
  UserDevice,
  ZipPackageMeta,
} from '../types/mod';
import {
  deleteModApi,
  deleteUserApi,
  downloadOwnerBackupJson,
  downloadRenderBundleZip,
  fetchHealthStatus,
  fetchMods,
  fetchSettings,
  fetchUsers,
  resetAllDataApi,
  resetStatApi,
  restoreOwnerBackupJson,
  saveModApi,
  saveSettingsApi,
  syncOfflineModsToServer,
  toggleBlockUserApi,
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
import { RealOnlineTerminal } from './RealOnlineTerminal';
import { ZipUploader } from './ZipUploader';

interface OwnerDashboardProps {
  token: string;
  onLogout: () => void;
  onBackToStore: () => void;
  onOpenAdmin: () => void;
  onPreviewLoader: () => void;
  onModsChanged: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
}

const DEFAULT_TEXTS = {
  logoText: 'LMOD-FREE',
  heroTitle: 'Download The Best Game Mods Instantly',
  heroSubtitle:
    'Discover, download, and manage verified .zip game mod packages for your favorite titles.',
  safePromise:
    "Every mod on LMOD-FREE is made or reviewed by Loch's team before it goes online. They are safe to use: no virus, no malware, no spyware, and nothing that steals your data. Our mods never ask for your passwords, your bank details or any payment.",
  safeRules:
    'Download only from this website or our official Telegram channels.\nNever type your game, Google or Telegram password into a mod menu.\nDon\'t download "the same mod" from random links or videos.\nUse mods in online games at your own risk. A game can ban accounts.',
  loaderTitle: 'Welcome to LMOD-FREE',
  loaderSubtitle: 'Your DarkRed Terminal destination for verified .zip game mods',
  loaderImage: '',
};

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

export function OwnerDashboard({
  token,
  onLogout,
  onBackToStore,
  onOpenAdmin,
  onPreviewLoader,
  onModsChanged,
  onNotify,
}: OwnerDashboardProps) {
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [mods, setMods] = useState<ModItem[]>([]);
  const [healthStatus, setHealthStatus] = useState<HealthStatusResponse | null>(null);
  const [exportingRenderZip, setExportingRenderZip] = useState(false);
  const [exportingBackupJson, setExportingBackupJson] = useState(false);
  const [restoringBackupJson, setRestoringBackupJson] = useState(false);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  // Registered Devices Overlay
  const [usersOpen, setUsersOpen] = useState(false);
  const [users, setUsers] = useState<UserDevice[]>([]);
  const [userSearch, setUserSearch] = useState('');

  // Website Texts
  const [logoText, setLogoText] = useState('');
  const [heroTitle, setHeroTitle] = useState('');
  const [heroSubtitle, setHeroSubtitle] = useState('');
  const [safePromise, setSafePromise] = useState('');
  const [safeRules, setSafeRules] = useState('');
  const [savingTexts, setSavingTexts] = useState(false);

  // Loading Screen Settings
  const [loaderTitle, setLoaderTitle] = useState('');
  const [loaderSubtitle, setLoaderSubtitle] = useState('');
  const [loaderImage, setLoaderImage] = useState('');
  const [loaderPreviewFailed, setLoaderPreviewFailed] = useState(false);
  const [savingLoader, setSavingLoader] = useState(false);

  // Community Links
  const [editLinkIdx, setEditLinkIdx] = useState<number | null>(null);
  const [linkName, setLinkName] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkIcon, setLinkIcon] = useState('fa-telegram');
  const [linkColor, setLinkColor] = useState('#dc2626');
  const [linkImage, setLinkImage] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  // Categories
  const [newCatName, setNewCatName] = useState('');
  const [newCatIcon, setNewCatIcon] = useState('fa-car');
  const [editingCatIdx, setEditingCatIdx] = useState<number | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [editCatIcon, setEditCatIcon] = useState('fa-car');

  // Add/Edit Mod with .zip Upload
  const [editModId, setEditModId] = useState<number | null>(null);
  const [modTitle, setModTitle] = useState('');
  const [modGame, setModGame] = useState('');
  const [modCategory, setModCategory] = useState('');
  const [modDesc, setModDesc] = useState('');
  const [modImages, setModImages] = useState<string[]>([]);
  const [modAuthor, setModAuthor] = useState('Loch');
  const [modVersion, setModVersion] = useState('1.0');
  const [modSize, setModSize] = useState('15MB');
  const [modBadge, setModBadge] = useState<ModBadge>('NEW');
  const [modFeatures, setModFeatures] = useState('');
  const [modYoutube, setModYoutube] = useState('');
  const [sourceMode, setSourceMode] = useState<'zip' | 'url'>('zip');
  const [modZipFile, setModZipFile] = useState<ZipPackageMeta | null>(null);
  const [modMediafireUrl, setModMediafireUrl] = useState('');
  const [modDownloadUrl, setModDownloadUrl] = useState('');
  const [uploadingPackage, setUploadingPackage] = useState(false);
  const [autoUpdatingPackage, setAutoUpdatingPackage] = useState(false);
  const [editingIsLocalMod, setEditingIsLocalMod] = useState(false);
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [modDisableDownload, setModDisableDownload] = useState(false);
  const [togglingModId, setTogglingModId] = useState<number | null>(null);
  const [savingMod, setSavingMod] = useState(false);
  const [saveUploadProgress, setSaveUploadProgress] = useState<ZipUploadProgress | null>(null);
  const [syncingOffline, setSyncingOffline] = useState(false);
  const [syncProgressInfo, setSyncProgressInfo] = useState<OfflineSyncProgress | null>(null);
  const [modError, setModError] = useState<string | null>(null);

  // Confirmation dialog state
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    message: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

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
    const [cfgRes, mRes, healthRes] = await Promise.allSettled([
      fetchSettings(),
      fetchMods(),
      fetchHealthStatus(),
    ]);
    if (healthRes.status === 'fulfilled') {
      setHealthStatus(healthRes.value);
    }
    if (mRes.status === 'fulfilled') {
      setMods(mRes.value);
    }
    if (cfgRes.status === 'fulfilled') {
      const cfg = cfgRes.value;
      setSettings(cfg);
      setLogoText(cfg.logoText || '');
      setHeroTitle(cfg.heroTitle || '');
      setHeroSubtitle(cfg.heroSubtitle || '');
      setSafePromise(cfg.safePromise || '');
      setSafeRules(cfg.safeRules || '');
      setLoaderTitle(cfg.loaderTitle || '');
      setLoaderSubtitle(cfg.loaderSubtitle || '');
      setLoaderImage(cfg.loaderImage || '');
      setLoaderPreviewFailed(false);
      setModCategory((prev) => prev || cfg.categories[0]?.id || 'action');
    } else if (mRes.status !== 'fulfilled') {
      onNotify('error', 'Failed to load Owner dashboard data.');
    }
  }

  useEffect(() => {
    void refreshAll();
    void handlePublishOfflineMods(false);
    const handleOnline = () => {
      void handlePublishOfflineMods(false);
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [token]);

  useEffect(() => {
    if (!usersOpen) return;
    const load = () => fetchUsers(token).then(setUsers).catch(() => {});
    load();
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, [usersOpen, token]);

  async function handleToggleControl(
    key: 'maintenance' | 'downloadsEnabled' | 'adminPanelEnabled',
    val: boolean
  ) {
    if (!settings) return;
    const prev = settings[key];
    setSettings({ ...settings, [key]: val });
    const res = await saveSettingsApi(token, { [key]: val });
    if (res.ok && res.settings) {
      setSettings(res.settings);
      onModsChanged();
      onNotify('success', 'Site control updated.');
    } else {
      setSettings({ ...settings, [key]: prev });
      onNotify('error', res.error || 'Failed to update site control.');
    }
  }

  async function handleExportRenderZip() {
    setExportingRenderZip(true);
    const res = await downloadRenderBundleZip(token);
    setExportingRenderZip(false);
    if (res.ok) {
      onNotify('success', 'Downloaded lmod-free-render.zip');
    } else {
      onNotify('error', res.error || 'Failed to export Render package.');
    }
  }

  async function handleExportBackupJson() {
    setExportingBackupJson(true);
    const res = await downloadOwnerBackupJson(token);
    setExportingBackupJson(false);
    if (res.ok) {
      onNotify('success', 'Downloaded store JSON backup.');
    } else {
      onNotify('error', res.error || 'Failed to export JSON backup.');
    }
  }

  function handleRestoreBackupFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        setConfirmAction({
          title: 'Restore Store Backup',
          message: `Restore store mods, visits, downloads, loves, ratings, and settings from "${file.name}"?`,
          onConfirm: async () => {
            setRestoringBackupJson(true);
            const res = await restoreOwnerBackupJson(token, parsed);
            setRestoringBackupJson(false);
            if (res.ok) {
              onNotify(
                'success',
                `Restored ${res.modsCount ?? 0} mods & ${res.visits ?? 0} visits.`
              );
              await refreshAll();
              onModsChanged();
            } else {
              onNotify('error', res.error || 'Backup restore failed.');
            }
          },
        });
      } catch {
        onNotify('error', 'Selected file is not valid JSON.');
      }
    };
    reader.onerror = () => onNotify('error', 'Failed to read backup file.');
    reader.readAsText(file);
  }

  async function handleSaveTexts() {
    setSavingTexts(true);
    const res = await saveSettingsApi(token, {
      logoText,
      heroTitle,
      heroSubtitle,
      safePromise,
      safeRules,
    });
    setSavingTexts(false);
    if (res.ok && res.settings) {
      setSettings(res.settings);
      onModsChanged();
      onNotify('success', 'Website texts updated!');
    } else {
      onNotify('error', res.error || 'Failed to save texts.');
    }
  }

  async function handleSaveLoader() {
    setSavingLoader(true);
    const res = await saveSettingsApi(token, {
      loaderTitle,
      loaderSubtitle,
      loaderImage,
    });
    setSavingLoader(false);
    if (res.ok && res.settings) {
      setSettings(res.settings);
      onModsChanged();
      onNotify('success', 'Loading screen updated!');
    } else {
      onNotify('error', res.error || 'Failed to save loader settings.');
    }
  }

  function handleResetLoaderDefaults() {
    setConfirmAction({
      title: 'Reset Loader Settings',
      message: 'Reset Loading Screen title, subtitle, and image to defaults?',
      onConfirm: async () => {
        setLoaderTitle(DEFAULT_TEXTS.loaderTitle);
        setLoaderSubtitle(DEFAULT_TEXTS.loaderSubtitle);
        setLoaderImage(DEFAULT_TEXTS.loaderImage);
        setLoaderPreviewFailed(false);
        const res = await saveSettingsApi(token, {
          loaderTitle: DEFAULT_TEXTS.loaderTitle,
          loaderSubtitle: DEFAULT_TEXTS.loaderSubtitle,
          loaderImage: DEFAULT_TEXTS.loaderImage,
        });
        if (res.ok && res.settings) {
          setSettings(res.settings);
          onModsChanged();
          onNotify('success', 'Loading screen reset to defaults.');
        }
      },
    });
  }

  function resetLinkForm() {
    setEditLinkIdx(null);
    setLinkName('');
    setLinkUrl('');
    setLinkIcon('fa-telegram');
    setLinkColor('#dc2626');
    setLinkImage('');
  }

  async function handleSaveCommunityLink(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    if (!linkName.trim() || !isSafeHttpUrl(linkUrl.trim())) {
      onNotify('error', 'Provide a valid link name and https:// URL.');
      return;
    }

    setSavingLink(true);
    const current = [...(settings.communityLinks || [])];
    const nextItem: CommunityLink = {
      id: editLinkIdx !== null ? current[editLinkIdx].id || String(Date.now()) : String(Date.now()),
      name: linkName.trim(),
      url: linkUrl.trim(),
      icon: linkIcon.trim() || 'fa-link',
      color: linkColor || '#dc2626',
      image: linkImage,
    };

    if (editLinkIdx !== null) {
      current[editLinkIdx] = nextItem;
    } else {
      current.push(nextItem);
    }

    const res = await saveSettingsApi(token, { communityLinks: current });
    setSavingLink(false);
    if (res.ok && res.settings) {
      setSettings(res.settings);
      resetLinkForm();
      onModsChanged();
      onNotify('success', 'Community links updated!');
    } else {
      onNotify('error', res.error || 'Failed to save link.');
    }
  }

  function handleDeleteCommunityLink(idx: number) {
    if (!settings) return;
    const link = settings.communityLinks[idx];
    setConfirmAction({
      title: 'Delete Community Link',
      message: `Remove "${link.name}" from Join Channels modal?`,
      onConfirm: async () => {
        const nextLinks = settings.communityLinks.filter((_, i) => i !== idx);
        const res = await saveSettingsApi(token, { communityLinks: nextLinks });
        if (res.ok && res.settings) {
          setSettings(res.settings);
          if (editLinkIdx === idx) resetLinkForm();
          onModsChanged();
          onNotify('success', 'Community link deleted.');
        }
      },
    });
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

  function handleDeleteCategory(idx: number) {
    if (!settings) return;
    const cat = settings.categories[idx];
    setConfirmAction({
      title: 'Delete Category',
      message: `Delete category "${cat.name}"?`,
      onConfirm: async () => {
        const nextCats = settings.categories.filter((_, i) => i !== idx);
        const res = await saveSettingsApi(token, { categories: nextCats });
        if (res.ok && res.settings) {
          setSettings(res.settings);
          onModsChanged();
          onNotify('success', 'Category deleted.');
        }
      },
    });
  }

  function resetModForm() {
    setEditModId(null);
    setModTitle('');
    setModGame('');
    setModCategory(settings?.categories[0]?.id || 'action');
    setModDesc('');
    setModImages([]);
    setModAuthor('Loch');
    setModVersion('1.0');
    setModSize('15MB');
    setModBadge('NEW');
    setModFeatures('');
    setModYoutube('');
    setModDisableDownload(false);
    setSourceMode('zip');
    setModZipFile(null);
    setModMediafireUrl('');
    setModDownloadUrl('');
    setEditingIsLocalMod(false);
    setAutoUpdatingPackage(false);
    setModError(null);
  }

  function startEditMod(mod: ModItem) {
    setEditModId(mod.id);
    setModTitle(mod.title);
    setModGame(mod.game);
    setModCategory(mod.category || settings?.categories[0]?.id || 'action');
    setModDesc(mod.desc);
    setModImages(mod.images || []);
    setModAuthor(mod.author || 'Loch');
    setModVersion(mod.version || '1.0');
    setModSize(mod.size || '15MB');
    setModBadge(mod.badge || 'NEW');
    setModFeatures((mod.features || []).join('\n'));
    setModYoutube(mod.youtubeUrl || '');
    setModDisableDownload(Boolean(mod.disableDownload));
    if (mod.zipFile) {
      setSourceMode('zip');
      setModZipFile(mod.zipFile);
      setModMediafireUrl(mod.mediafireUrl || '');
      setModDownloadUrl('');
      setEditingIsLocalMod(isLocalOfflinePackage(mod.zipFile?.storedName));
    } else {
      setSourceMode('url');
      setModZipFile(null);
      setModMediafireUrl('');
      setModDownloadUrl(mod.downloadUrl || mod.mediafireUrl || '');
      setEditingIsLocalMod(false);
    }
    setModError(null);
    document.getElementById('owner-mod-section')?.scrollIntoView({ behavior: 'smooth' });
  }

  async function handleZipPackageChange(uploaded: ZipPackageMeta | null) {
    setModError(null);
    setModZipFile(uploaded);
    if (!uploaded) return;

    setModSize(uploaded.sizeFormatted);
    if (!modTitle.trim()) {
      setModTitle(deriveModTitleFromZipName(uploaded.originalName));
    }

    if (editModId !== null) {
      setAutoUpdatingPackage(true);
      const patchRes = await updateModPackageApi(token, editModId, uploaded, uploaded.sizeFormatted, 'primary');
      setAutoUpdatingPackage(false);

      if (!patchRes.ok || !patchRes.mod) {
        setModError(patchRes.error || 'Failed to update uploaded file into this mod.');
        onNotify('error', patchRes.error || 'Failed to update mod file.');
        return;
      }

      const updatedMod = patchRes.mod;
      const finalPkg = updatedMod.zipFile ?? uploaded;
      setModZipFile(finalPkg);
      setEditingIsLocalMod(isLocalOfflinePackage(finalPkg.storedName));
      setModSize(updatedMod.size || uploaded.sizeFormatted);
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
    setModError(null);

    if (uploadingPackage || autoUpdatingPackage) {
      setModError('Please wait for the file upload & sync to complete.');
      return;
    }

    const activeZip = sourceMode === 'zip' ? modZipFile : null;
    const normalizedMediafire = normalizeExternalDownloadUrl(modMediafireUrl);
    const activeUrl =
      sourceMode === 'url' ? normalizeExternalDownloadUrl(modDownloadUrl) : '';

    if (sourceMode === 'zip' && normalizedMediafire && !isSafeHttpUrl(normalizedMediafire)) {
      setModError('Links Mediafire must be a valid https:// or http:// URL.');
      return;
    }

    const activeMediafireUrl =
      sourceMode === 'zip'
        ? normalizedMediafire
        : /mediafire\.com/i.test(activeUrl)
        ? activeUrl
        : '';

    const check = validateModInput({
      title: modTitle,
      game: modGame,
      category: modCategory,
      desc: modDesc,
      downloadUrl: activeUrl || activeMediafireUrl,
      hasZipFile: Boolean(activeZip),
      youtubeUrl: modYoutube,
    });

    if (!check.ok) {
      setModError(check.error || 'Please check required mod fields.');
      return;
    }

    setSavingMod(true);
    setSaveUploadProgress(null);
    const features = modFeatures
      .split('\n')
      .map((f) => f.trim())
      .filter(Boolean);

    const res = await saveModApi(
      token,
      {
        id: editModId ?? undefined,
        title: modTitle.trim(),
        game: modGame.trim(),
        category: modCategory,
        desc: modDesc.trim(),
        images: modImages,
        author: modAuthor.trim() || 'Loch',
        version: modVersion.trim() || '1.0',
        size: modSize.trim() || (activeZip ? activeZip.sizeFormatted : '15MB'),
        badge: modBadge,
        features,
        youtubeUrl: modYoutube.trim(),
        downloadUrl: activeUrl,
        mediafireUrl: activeMediafireUrl,
        zipFile: activeZip,
        extraZipFile: null,
        disableDownload: modDisableDownload,
      },
      (progress) => {
        setSaveUploadProgress(progress);
      }
    );
    setSavingMod(false);
    setSaveUploadProgress(null);

    if (!res.ok) {
      setModError(res.error || 'Failed to save mod.');
      return;
    }

    if (res.savedOfflineOnly) {
      onNotify(
        'error',
        'No internet connection — saved offline on this phone only. Reconnect to publish to all phones.'
      );
    } else {
      onNotify('success', editModId ? 'Mod updated & live on all phones!' : 'Mod published live on all phones!');
    }
    resetModForm();
    await refreshAll();
    onModsChanged();
  }

  async function handleToggleModDownload(mod: ModItem) {
    if (togglingModId === mod.id) return;
    setTogglingModId(mod.id);
    const res = await toggleModDownloadApi(token, mod);
    setTogglingModId(null);

    if (res.ok && res.mod) {
      const updated = res.mod;
      setMods((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      if (editModId === updated.id) {
        setModDisableDownload(Boolean(updated.disableDownload));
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

  function handleResetStat(
    field: 'visits' | 'visits_minus_one' | 'global_downloads' | 'global_loves_ratings' | 'mods',
    label: string
  ) {
    setConfirmAction({
      title: field === 'visits_minus_one' ? 'Remove 1 Visit' : `Reset ${label}`,
      message:
        field === 'visits_minus_one'
          ? 'Subtract 1 from the total visit counter?'
          : `Are you sure you want to reset ${label}? This action cannot be undone.`,
      onConfirm: async () => {
        const res = await resetStatApi(token, field);
        if (res.ok) {
          onNotify('success', `${label} updated.`);
          await refreshAll();
          onModsChanged();
        } else {
          onNotify('error', res.error || 'Reset failed.');
        }
      },
    });
  }

  function handleResetAllData() {
    setConfirmAction({
      title: 'Reset ALL Data Completely',
      message:
        'Delete ALL mods, uploaded .zip packages, visits, downloads, loves, ratings, and activity logs? This cannot be undone.',
      onConfirm: async () => {
        const res = await resetAllDataApi(token);
        if (res.ok) {
          onNotify('success', 'All data reset to 0.');
          await refreshAll();
          onModsChanged();
        } else {
          onNotify('error', res.error || 'Failed to reset all data.');
        }
      },
    });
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
      <div className="mx-auto max-w-4xl">
        {/* Owner Terminal Header */}
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--nav-bg)] px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-red-500/45 bg-red-950/35">
              <Crown className="h-4.5 w-4.5 text-[var(--primary)]" />
            </div>
            <div>
              <p className="font-mono-tabular text-[10px] font-semibold tracking-widest text-red-400 uppercase">
                LAYLOCH // OWNER TERMINAL
              </p>
              <h1 className="font-display text-xl font-bold leading-tight tracking-tight">
                Master Control
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setUsersOpen(true)}
              className="flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Users className="h-3.5 w-3.5 text-red-400" />
              <span>Users</span>
            </button>

            <button
              type="button"
              onClick={handleExportRenderZip}
              disabled={exportingRenderZip}
              className="flex min-h-9 items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Archive className="h-3.5 w-3.5" />
              <span>{exportingRenderZip ? 'Packaging...' : 'Render .zip'}</span>
            </button>

            <button
              type="button"
              onClick={onOpenAdmin}
              className="flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Shield className="h-3.5 w-3.5 text-red-400" />
              <span>Open Admin Panel</span>
            </button>

            <button
              type="button"
              onClick={onBackToStore}
              className="flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer whitespace-nowrap shrink-0"
            >
              <Store className="h-3.5 w-3.5" />
              <span>Storefront</span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="flex min-h-9 items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-950/30 px-3 py-1.5 text-xs font-bold text-red-400 transition hover:bg-[var(--danger)] hover:text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        {/* REAL ONLINE TERMINAL */}
        <div className="mb-5">
          <RealOnlineTerminal
            mode="embedded"
            onOpenAdmin={onOpenAdmin}
            titleLabel="OWNER // REAL ONLINE TERMINAL"
          />
        </div>

        {/* MONGODB_URL CLOUD DATABASE & JSON BACKUP */}
        <section className="mb-5 rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display flex items-center gap-2 text-lg font-bold">
                <Database className="h-5 w-5 text-[var(--primary)]" />
                Database (MONGODB_URL) &amp; Backup
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Store data persists directly in your MONGODB_URL cloud database (db.json disabled) with manual JSON export/restore.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportBackupJson}
                disabled={exportingBackupJson}
                className="flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] disabled:opacity-60 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-red-400" />
                <span>{exportingBackupJson ? 'Exporting...' : 'Export Backup (.json)'}</span>
              </button>
              <button
                type="button"
                onClick={() => backupFileInputRef.current?.click()}
                disabled={restoringBackupJson}
                className="flex min-h-9 items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] disabled:opacity-60 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{restoringBackupJson ? 'Restoring...' : 'Restore Backup (.json)'}</span>
              </button>
              <input
                ref={backupFileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleRestoreBackupFileSelected}
                className="hidden"
              />
            </div>
          </div>

          {healthStatus && (
            <div
              className={`rounded-xl border p-4 text-xs ${
                healthStatus.db === 'mongodb'
                  ? 'border-emerald-500/40 bg-emerald-950/15'
                  : 'border-amber-500/50 bg-amber-950/20'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive
                    className={`h-4 w-4 ${
                      healthStatus.db === 'mongodb' ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  />
                  <span
                    className={`font-mono-tabular font-bold uppercase tracking-wider ${
                      healthStatus.db === 'mongodb' ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {healthStatus.db === 'mongodb'
                      ? 'MONGODB_URL // CONNECTED (NO db.json)'
                      : 'MONGODB_URL // IN-MEMORY ONLY (NO db.json)'}
                  </span>
                </div>
                <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                  ENGINE: {healthStatus.db.toUpperCase()}
                </span>
              </div>

              {healthStatus.db !== 'mongodb' && (
                <p className="mt-2 leading-relaxed text-amber-200/90">
                  {healthStatus.dbConfigured
                    ? 'MONGODB_URL is set, but currently unreachable (retrying automatically every 15s). Local db.json is disabled.'
                    : 'Set MONGODB_URL in your Environment Variables to persist Mods, Uploads, Users, Visits, Downloads, Loves, and Ratings. Local db.json is disabled.'}
                </p>
              )}

              {healthStatus.lastDbError && (
                <div className="mt-2 space-y-1.5">
                  <p className="font-mono-tabular break-all text-[11px] text-red-400">
                    Last DB Error: {healthStatus.lastDbError}
                  </p>
                  {/ssl alert number 80|tlsv1 alert internal error/i.test(healthStatus.lastDbError) && (
                    <p className="rounded-lg border border-red-500/30 bg-red-950/30 px-2.5 py-2 text-[11px] leading-relaxed text-red-200">
                      Fix Tip (SSL Alert 80): MongoDB Atlas rejects connections with TLS Alert 80 when Render&apos;s IP is not whitelisted or the cluster is paused. In MongoDB Atlas go to <strong>Security → Network Access → Add IP Address → Allow Access From Anywhere (0.0.0.0/0)</strong>, then wait 15s for automatic reconnect.
                    </p>
                  )}
                  {/ENOTFOUND|querySrv/i.test(healthStatus.lastDbError) && (
                    <p className="rounded-lg border border-red-500/30 bg-red-950/30 px-2.5 py-2 text-[11px] leading-relaxed text-red-200">
                      Fix Tip (DNS): The hostname in MONGODB_URL could not be resolved. Copy the exact connection string from MongoDB Atlas → Connect → Drivers.
                    </p>
                  )}
                  {/authentication failed|bad auth/i.test(healthStatus.lastDbError) && (
                    <p className="rounded-lg border border-red-500/30 bg-red-950/30 px-2.5 py-2 text-[11px] leading-relaxed text-red-200">
                      Fix Tip (Auth): Database username or password in MONGODB_URL was rejected. Verify the Database User credentials and URL-encode special password characters.
                    </p>
                  )}
                </div>
              )}

              {healthStatus.lastDbSyncAt && (
                <p className="font-mono-tabular mt-1.5 text-[11px] text-emerald-300/80">
                  Last Cloud Sync: {new Date(healthStatus.lastDbSyncAt).toLocaleString()}
                </p>
              )}
            </div>
          )}
        </section>

        {/* SECTION 1: SITE CONTROLS */}
        <section className="mb-5 rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-5">
          <h2 className="font-display mb-1 flex items-center gap-2 text-lg font-bold">
            <Power className="h-5 w-5 text-[var(--primary)]" />
            Site Controls
          </h2>
          <p className="mb-4 text-xs text-[var(--text-muted)]">
            Control site-wide access. Changes take effect immediately across Storefront &amp; Admin.
          </p>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--bg-color)] p-4">
              <div>
                <h3 className="text-sm font-bold">Maintenance Mode</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Close the entire website. Visitors will see &quot;Under Maintenance&quot;.
                </p>
              </div>
              <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                <input
                  type="checkbox"
                  aria-label="Toggle Maintenance Mode"
                  checked={Boolean(settings?.maintenance)}
                  onChange={(e) => handleToggleControl('maintenance', e.target.checked)}
                  className="peer sr-only"
                />
                <span className="h-6 w-12 rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)] transition peer-checked:bg-[var(--primary)]" />
                <span className="absolute left-1 h-4 w-4 rounded-full bg-white transition peer-checked:translate-x-6" />
              </label>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--bg-color)] p-4">
              <div>
                <h3 className="text-sm font-bold">Disable All Downloads</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Block all .zip and URL downloads while still letting users browse.
                </p>
              </div>
              <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                <input
                  type="checkbox"
                  aria-label="Disable All Downloads"
                  checked={settings?.downloadsEnabled === false}
                  onChange={(e) => handleToggleControl('downloadsEnabled', !e.target.checked)}
                  className="peer sr-only"
                />
                <span className="h-6 w-12 rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)] transition peer-checked:bg-[var(--primary)]" />
                <span className="absolute left-1 h-4 w-4 rounded-full bg-white transition peer-checked:translate-x-6" />
              </label>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--bg-color)] p-4">
              <div>
                <h3 className="text-sm font-bold">Disable Admin Panel</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Block admin logins to /admin &amp; /adminlayloch.html. Owner retains full access.
                </p>
              </div>
              <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                <input
                  type="checkbox"
                  aria-label="Disable Admin Panel"
                  checked={settings?.adminPanelEnabled === false}
                  onChange={(e) => handleToggleControl('adminPanelEnabled', !e.target.checked)}
                  className="peer sr-only"
                />
                <span className="h-6 w-12 rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)] transition peer-checked:bg-[var(--primary)]" />
                <span className="absolute left-1 h-4 w-4 rounded-full bg-white transition peer-checked:translate-x-6" />
              </label>
            </div>
          </div>
        </section>

        {/* SECTION 2: EDIT WEBSITE TEXTS */}
        <section className="mb-5 rounded-xl border border-[var(--border)] bg-[var(--card-bg)] p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="font-display flex items-center gap-2 text-lg font-bold">
              <PenLine className="h-5 w-5 text-[var(--primary)]" />
              Edit Website Texts
            </h2>
            <button
              type="button"
              onClick={handleSaveTexts}
              disabled={savingTexts}
              className="flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3.5 py-2 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] disabled:opacity-60 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              {savingTexts ? 'Saving...' : 'Save Texts'}
            </button>
          </div>

          <div className="space-y-3.5">
            <div>
              <label htmlFor="owner-logoText" className="mb-1 block text-xs text-[var(--text-muted)]">
                Logo Text
              </label>
              <div className="flex gap-2">
                <input
                  id="owner-logoText"
                  type="text"
                  value={logoText}
                  onChange={(e) => setLogoText(e.target.value)}
                  className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                />
                <button
                  type="button"
                  aria-label="Reset logo text"
                  onClick={() => setLogoText(DEFAULT_TEXTS.logoText)}
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-red-400 hover:border-[var(--primary)] cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="owner-heroTitle" className="mb-1 block text-xs text-[var(--text-muted)]">
                Hero Title (Main Headline)
              </label>
              <div className="flex gap-2">
                <input
                  id="owner-heroTitle"
                  type="text"
                  value={heroTitle}
                  onChange={(e) => setHeroTitle(e.target.value)}
                  className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                />
                <button
                  type="button"
                  aria-label="Reset hero title"
                  onClick={() => setHeroTitle(DEFAULT_TEXTS.heroTitle)}
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-red-400 hover:border-[var(--primary)] cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="owner-heroSubtitle"
                className="mb-1 block text-xs text-[var(--text-muted)]"
              >
                Hero Subtitle
              </label>
              <div className="flex gap-2">
                <input
                  id="owner-heroSubtitle"
                  type="text"
                  value={heroSubtitle}
                  onChange={(e) => setHeroSubtitle(e.target.value)}
                  className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                />
                <button
                  type="button"
                  aria-label="Reset hero subtitle"
                  onClick={() => setHeroSubtitle(DEFAULT_TEXTS.heroSubtitle)}
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-red-400 hover:border-[var(--primary)] cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="owner-safePromise"
                className="mb-1 block text-xs text-[var(--text-muted)]"
              >
                Safe Mods Promise (Modal Text)
              </label>
              <div className="flex gap-2">
                <textarea
                  id="owner-safePromise"
                  rows={2}
                  value={safePromise}
                  onChange={(e) => setSafePromise(e.target.value)}
                  className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                />
                <button
                  type="button"
                  aria-label="Reset safe promise"
                  onClick={() => setSafePromise(DEFAULT_TEXTS.safePromise)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-red-400 hover:border-[var(--primary)] cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="owner-safeRules" className="mb-1 block text-xs text-[var(--text-muted)]">
                How to Stay Safe (One rule per line)
              </label>
              <div className="flex gap-2">
                <textarea
                  id="owner-safeRules"
                  rows={3}
                  value={safeRules}
                  onChange={(e) => setSafeRules(e.target.value)}
                  className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                />
                <button
                  type="button"
                  aria-label="Reset safe rules"
                  onClick={() => setSafeRules(DEFAULT_TEXTS.safeRules)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-red-400 hover:border-[var(--primary)] cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 3: COMMUNITY LINKS */}
        <section className="mb-5 rounded-xl border border-[var(--border)] bg-[var(--card-bg)] p-5">
          <h2 className="font-display mb-3 flex items-center gap-2 text-lg font-bold">
            <LinkIcon className="h-5 w-5 text-[var(--primary)]" />
            Manage Community Links
          </h2>

          <div className="mb-4 space-y-2">
            {(settings?.communityLinks || []).map((link, idx) => (
              <div
                key={link.id || idx}
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3.5 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-3">
                  {link.image ? (
                    <img
                      src={link.image}
                      alt={link.name}
                      referrerPolicy="no-referrer"
                      className="h-9 w-9 shrink-0 rounded-lg object-cover"
                    />
                  ) : (
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-500/35 bg-red-950/30 text-red-400">
                      <LinkIcon className="h-4 w-4" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">{link.name}</p>
                    <p className="truncate text-xs text-[var(--text-muted)]">{link.url}</p>
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    aria-label={`Edit link ${link.name}`}
                    onClick={() => {
                      setEditLinkIdx(idx);
                      setLinkName(link.name);
                      setLinkUrl(link.url);
                      setLinkIcon(link.icon || 'fa-telegram');
                      setLinkColor(link.color || '#dc2626');
                      setLinkImage(link.image || '');
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-red-400 hover:border-[var(--primary)] cursor-pointer"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete link ${link.name}`}
                    onClick={() => handleDeleteCommunityLink(idx)}
                    className="flex h-8 w-8 items-center justify-center rounded-md bg-[var(--danger)] text-white hover:bg-red-600 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <form
            onSubmit={handleSaveCommunityLink}
            className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg-color)]/60 p-4"
          >
            <h3 className="font-mono-tabular text-xs font-bold tracking-wider text-red-400 uppercase">
              {editLinkIdx !== null ? 'Edit Link' : 'Add New Link'}
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                required
                value={linkName}
                onChange={(e) => setLinkName(e.target.value)}
                placeholder="Link Name (e.g. Telegram)"
                aria-label="Community link name"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
              <input
                type="url"
                required
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                placeholder="https://t.me/..."
                aria-label="Community link URL"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <input
                type="text"
                value={linkIcon}
                onChange={(e) => setLinkIcon(e.target.value)}
                placeholder="fa-telegram"
                aria-label="FontAwesome icon class"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
              <input
                type="color"
                value={linkColor}
                onChange={(e) => setLinkColor(e.target.value)}
                aria-label="Accent color"
                className="h-10 w-full cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--bg-color)] p-1"
              />
              <input
                type="file"
                accept="image/*"
                aria-label="Optional custom icon image"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    try {
                      setLinkImage(await compressImageToBase64(file));
                    } catch {
                      // ignore invalid image
                    }
                  }
                  e.target.value = '';
                }}
                className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--bg-color)] px-2 py-1.5 text-xs text-[var(--text-muted)]"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={savingLink}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] py-2.5 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                {editLinkIdx !== null ? 'Save Link Changes' : 'Add Link'}
              </button>
              {editLinkIdx !== null && (
                <button
                  type="button"
                  onClick={resetLinkForm}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-semibold text-[var(--text-main)] cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </section>

        {/* SECTION 4: LOADING SCREEN SETTINGS */}
        <section className="mb-5 rounded-xl border border-[var(--border)] bg-[var(--card-bg)] p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display flex items-center gap-2 text-lg font-bold">
              <Loader2 className="h-5 w-5 text-[var(--primary)]" />
              Loading Screen Settings
            </h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onPreviewLoader}
                className="flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-2 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer"
              >
                <Eye className="h-3.5 w-3.5 text-red-400" />
                Preview Loader
              </button>
              <button
                type="button"
                onClick={handleResetLoaderDefaults}
                className="flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-950/30 px-3 py-2 text-xs font-semibold text-red-400 transition hover:bg-[var(--danger)] hover:text-white cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reset
              </button>
              <button
                type="button"
                onClick={handleSaveLoader}
                disabled={savingLoader}
                className="flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3.5 py-2 text-xs font-bold text-white transition hover:bg-[var(--primary-hover)] cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                {savingLoader ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="owner-loaderTitle" className="mb-1 block text-xs text-[var(--text-muted)]">
                Loader Title
              </label>
              <input
                id="owner-loaderTitle"
                type="text"
                value={loaderTitle}
                onChange={(e) => setLoaderTitle(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>
            <div>
              <label
                htmlFor="owner-loaderSub"
                className="mb-1 block text-xs text-[var(--text-muted)]"
              >
                Loader Subtitle
              </label>
              <input
                id="owner-loaderSub"
                type="text"
                value={loaderSubtitle}
                onChange={(e) => setLoaderSubtitle(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>
          </div>

          <div className="mt-3">
            <label className="mb-1 block text-xs text-[var(--text-muted)]">
              Loader Image (Optional — falls back to Terminal emblem)
            </label>
            <div className="flex items-center gap-3">
              <div className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-color)]">
                {loaderImage && !loaderPreviewFailed ? (
                  <>
                    <img
                      src={loaderImage}
                      alt="Loader preview"
                      referrerPolicy="no-referrer"
                      onError={() => setLoaderPreviewFailed(true)}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      aria-label="Remove loader image"
                      onClick={() => setLoaderImage('')}
                      className="absolute top-0 right-0 flex h-5 w-5 items-center justify-center rounded-bl bg-[var(--danger)] text-white cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </>
                ) : (
                  <Terminal className="h-6 w-6 text-[var(--primary)]" />
                )}
              </div>
              <input
                type="file"
                accept="image/*"
                aria-label="Upload loader image"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    try {
                      setLoaderPreviewFailed(false);
                      setLoaderImage(await compressImageToBase64(file));
                    } catch {
                      // ignore invalid image
                    }
                  }
                  e.target.value = '';
                }}
                className="flex-1 rounded-lg border border-dashed border-[var(--border)] bg-[var(--bg-color)] p-2.5 text-xs text-[var(--text-muted)]"
              />
            </div>
          </div>
        </section>

        {/* SECTION 5: MANAGE CATEGORIES */}
        <section className="mb-5 rounded-xl border border-[var(--border)] bg-[var(--card-bg)] p-5">
          <h2 className="font-display mb-3 flex items-center gap-2 text-lg font-bold">
            <Tag className="h-5 w-5 text-[var(--primary)]" />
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
                    className="flex items-center gap-1 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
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
              placeholder="Category Name (e.g. Racing)"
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

        {/* SECTION 6: ADD / EDIT MOD + UPLOAD .ZIP */}
        <section
          id="owner-mod-section"
          className="mb-5 rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-5"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display flex items-center gap-2 text-lg font-bold">
              <PlusCircle className="h-5 w-5 text-[var(--primary)]" />
              {editModId ? 'Edit Mod & Package (.zip / .apk / .lua)' : 'Add Mod & Upload (.zip / .apk / .lua)'}
            </h2>
            {editModId && (
              <button
                type="button"
                onClick={resetModForm}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-main)] hover:border-[var(--primary)] cursor-pointer"
              >
                New Mod Mode
              </button>
            )}
          </div>

          {editModId && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-950/25 px-3.5 py-2.5 text-xs">
              <div className="min-w-0">
                <span className="font-mono-tabular font-bold uppercase tracking-wider text-red-400">
                  EDITING MOD #{editModId}
                </span>
                <p className="truncate font-semibold text-[var(--text-main)]">
                  {modTitle || 'Selected Mod'} — Upload/Replace .zip, .apk, or .lua below to update immediately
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
                <label htmlFor="owner-mod-title" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Mod Title
                </label>
                <input
                  id="owner-mod-title"
                  type="text"
                  required
                  value={modTitle}
                  onChange={(e) => setModTitle(e.target.value)}
                  placeholder="e.g. PULA V8.3 MOD MENU V1"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>

              <div>
                <label htmlFor="owner-mod-game" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Game Name
                </label>
                <input
                  id="owner-mod-game"
                  type="text"
                  required
                  value={modGame}
                  onChange={(e) => setModGame(e.target.value)}
                  placeholder="e.g. Dude Theft Wars"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="owner-mod-cat" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Category
                </label>
                <select
                  id="owner-mod-cat"
                  required
                  value={modCategory}
                  onChange={(e) => setModCategory(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                >
                  {modCategory &&
                    !(settings?.categories || []).some((c) => c.id === modCategory) && (
                      <option value={modCategory}>{modCategory}</option>
                    )}
                  {(settings?.categories || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="owner-mod-badge" className="mb-1 block text-xs text-[var(--text-muted)]">
                  Badge
                </label>
                <select
                  id="owner-mod-badge"
                  value={modBadge}
                  onChange={(e) => setModBadge(e.target.value as ModBadge)}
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
              <label htmlFor="owner-mod-desc" className="mb-1 block text-xs text-[var(--text-muted)]">
                Description
              </label>
              <textarea
                id="owner-mod-desc"
                required
                rows={3}
                value={modDesc}
                onChange={(e) => setModDesc(e.target.value)}
                placeholder="Short description..."
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>

            {/* Download Package Source */}
            <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono-tabular text-xs font-bold tracking-wide uppercase">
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
                    value={modZipFile}
                    isEditingExisting={editModId !== null}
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
                        htmlFor="owner-mod-mediafire-url"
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
                        id="owner-mod-mediafire-url"
                        type="url"
                        value={modMediafireUrl}
                        onChange={(e) => setModMediafireUrl(e.target.value)}
                        placeholder="https://www.mediafire.com/file/..."
                        aria-label="Links Mediafire URL"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-sky-500"
                      />
                      {modMediafireUrl.trim() && (
                        <button
                          type="button"
                          onClick={() => setModMediafireUrl('')}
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
                <input
                  type="url"
                  value={modDownloadUrl}
                  onChange={(e) => setModDownloadUrl(e.target.value)}
                  placeholder="https://www.mediafire.com/file/..."
                  aria-label="Links Mediafire or External Download URL"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
                />
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs text-[var(--text-muted)]">
                Preview Images (Optional)
              </label>
              {modImages.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {modImages.map((src, idx) => (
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
                        aria-label={`Remove image ${idx + 1}`}
                        onClick={() => setModImages((prev) => prev.filter((_, i) => i !== idx))}
                        className="absolute top-0 right-0 flex h-5 w-5 items-center justify-center rounded-bl bg-[var(--danger)] text-white cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <input
                type="file"
                accept="image/*"
                multiple
                aria-label="Upload preview images"
                onChange={async (e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = '';
                  const compressed = await Promise.all(
                    files.map((f) => compressImageToBase64(f).catch(() => null))
                  );
                  const valid = compressed.filter((b): b is string => Boolean(b));
                  if (valid.length > 0) {
                    setModImages((prev) => [...prev, ...valid]);
                  }
                }}
                className="w-full rounded-lg border border-dashed border-[var(--border)] bg-[var(--bg-color)] p-3 text-xs text-[var(--text-muted)]"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <input
                type="text"
                value={modAuthor}
                onChange={(e) => setModAuthor(e.target.value)}
                placeholder="Author"
                aria-label="Author"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
              />
              <input
                type="text"
                value={modVersion}
                onChange={(e) => setModVersion(e.target.value)}
                placeholder="Version"
                aria-label="Version"
                className="font-mono-tabular rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
              />
              <input
                type="text"
                value={modSize}
                onChange={(e) => setModSize(e.target.value)}
                placeholder="Size"
                aria-label="Size"
                className="font-mono-tabular rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <textarea
                rows={2}
                value={modFeatures}
                onChange={(e) => setModFeatures(e.target.value)}
                placeholder="Features (one per line)"
                aria-label="Mod features"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
              <input
                type="url"
                value={modYoutube}
                onChange={(e) => setModYoutube(e.target.value)}
                placeholder="YouTube Video Link (Optional)"
                aria-label="YouTube video link"
                className="rounded-lg border border-[var(--border)] bg-[var(--bg-color)] px-3 py-2.5 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>

            {modError && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-400"
              >
                {modError}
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
                  : editModId
                  ? 'Save Changes'
                  : 'Add Mod'}
              </button>
              {editModId && (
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
          <div className="mt-6 border-t border-[var(--border)] pt-5">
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
                          aria-label={`Download package for ${mod.title}`}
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
                        onClick={() =>
                          setConfirmAction({
                            title: 'Delete Mod',
                            message: `Delete "${mod.title}" permanently?`,
                            onConfirm: async () => {
                              const res = await deleteModApi(token, mod.id);
                              if (res.ok) {
                                onNotify('success', `Deleted "${mod.title}"`);
                                if (editModId === mod.id) resetModForm();
                                await refreshAll();
                                onModsChanged();
                              }
                            },
                          })
                        }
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

        {/* SECTION 7: DANGER ZONE */}
        <section className="rounded-xl border border-red-500/50 bg-[var(--card-bg)] p-5">
          <h2 className="font-display mb-1 flex items-center gap-2 text-lg font-bold text-red-400">
            <AlertTriangle className="h-5 w-5" />
            Danger Zone
          </h2>
          <p className="mb-4 text-xs text-[var(--text-muted)]">
            Deleting or resetting data is irreversible. Please proceed carefully.
          </p>

          <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-color)] p-3.5 text-center">
              <h3 className="mb-2.5 text-xs font-bold text-[var(--text-muted)]">Visits</h3>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => handleResetStat('visits', 'Visits')}
                  className="flex flex-1 items-center justify-center gap-1 rounded-md bg-[var(--danger)] py-2 text-xs font-bold text-white hover:bg-red-600 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  Reset
                </button>
                <button
                  type="button"
                  onClick={() => handleResetStat('visits_minus_one', 'Visits (-1)')}
                  className="flex flex-1 items-center justify-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-2 text-xs font-bold text-[var(--text-main)] hover:border-[var(--primary)] cursor-pointer"
                >
                  <Minus className="h-3 w-3" />1
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-color)] p-3.5 text-center">
              <h3 className="mb-2.5 text-xs font-bold text-[var(--text-muted)]">Downloads</h3>
              <button
                type="button"
                onClick={() => handleResetStat('global_downloads', 'Downloads')}
                className="flex w-full items-center justify-center gap-1 rounded-md bg-[var(--danger)] py-2 text-xs font-bold text-white hover:bg-red-600 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                Reset
              </button>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-color)] p-3.5 text-center">
              <h3 className="mb-2.5 text-xs font-bold text-[var(--text-muted)]">Mods</h3>
              <button
                type="button"
                onClick={() => handleResetStat('mods', 'All Mods')}
                className="flex w-full items-center justify-center gap-1 rounded-md bg-[var(--danger)] py-2 text-xs font-bold text-white hover:bg-red-600 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                Reset
              </button>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-color)] p-3.5 text-center">
              <h3 className="mb-2.5 text-xs font-bold text-[var(--text-muted)]">
                Ratings &amp; Loves
              </h3>
              <button
                type="button"
                onClick={() => handleResetStat('global_loves_ratings', 'Ratings & Loves')}
                className="flex w-full items-center justify-center gap-1 rounded-md bg-[var(--danger)] py-2 text-xs font-bold text-white hover:bg-red-600 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                Reset
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={handleResetAllData}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--danger)] py-3 text-sm font-bold text-white hover:bg-red-600 cursor-pointer"
          >
            <AlertTriangle className="h-4 w-4" />
            Reset ALL Data Completely
          </button>
        </section>
      </div>

      {/* REGISTERED DEVICES OVERLAY */}
      {usersOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Registered Devices"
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
                placeholder="Search devices by name, device, country..."
                aria-label="Search registered devices"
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
                    className={`flex items-center justify-between gap-4 rounded-xl border p-4 ${
                      isOwner
                        ? 'border-red-500/60 bg-red-950/25 shadow-md shadow-red-950/30'
                        : 'border-[var(--border)] bg-[var(--card-bg)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="mb-2 flex items-center gap-3">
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
                      <div className="grid grid-cols-[85px_1fr] gap-y-1 text-xs">
                        <span className="text-[var(--text-muted)]">Device:</span>
                        <span className="truncate">{u.device}</span>
                        <span className="text-[var(--text-muted)]">Version:</span>
                        <span className="font-mono-tabular truncate">{u.version}</span>
                        <span className="text-[var(--text-muted)]">Country:</span>
                        <span>
                          {getFlagEmoji(u.country)} ({u.country})
                        </span>
                      </div>
                    </div>

                    {!isOwner && (
                      <div className="flex shrink-0 flex-col items-center gap-2.5">
                        <label
                          className="relative inline-flex cursor-pointer items-center"
                          title={u.isBlocked ? 'Unblock Device' : 'Block Device'}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Block or unblock ${u.name}`}
                            checked={u.isBlocked}
                            onChange={async () => {
                              const res = await toggleBlockUserApi(token, u.id);
                              if (res.ok) {
                                onNotify(
                                  'success',
                                  res.isBlocked ? `Blocked ${u.name}` : `Unblocked ${u.name}`
                                );
                                setUsers(await fetchUsers(token));
                              }
                            }}
                            className="peer sr-only"
                          />
                          <span className="h-6 w-11 rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)] transition peer-checked:bg-[var(--primary)]" />
                          <span className="absolute left-1 h-4 w-4 rounded-full bg-white transition peer-checked:translate-x-5" />
                        </label>
                        <button
                          type="button"
                          aria-label={`Delete device ${u.name}`}
                          onClick={() =>
                            setConfirmAction({
                              title: 'Delete Device',
                              message: `Delete device "${u.name}"?`,
                              onConfirm: async () => {
                                const res = await deleteUserApi(token, u.id);
                                if (res.ok) {
                                  onNotify('success', `Deleted ${u.name}`);
                                  setUsers(await fetchUsers(token));
                                }
                              },
                            })
                          }
                          className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--danger)] text-white hover:bg-red-600 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* CONFIRMATION DIALOG */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={confirmAction.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-6 text-center shadow-2xl">
            <AlertTriangle className="mx-auto mb-3 h-10 w-10 text-[var(--primary)]" />
            <h3 className="font-display mb-1 text-lg font-bold">{confirmAction.title}</h3>
            <p className="mb-5 text-xs text-[var(--text-muted)]">{confirmAction.message}</p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] py-2.5 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const act = confirmAction.onConfirm;
                  setConfirmAction(null);
                  await act();
                }}
                className="flex-1 rounded-lg bg-[var(--danger)] py-2.5 text-xs font-bold text-white hover:bg-red-600 cursor-pointer"
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
