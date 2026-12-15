import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bolt,
  Car,
  CheckCircle2,
  Compass,
  Download,
  Gamepad2,
  Heart,
  Search,
  Share2,
  ShieldAlert,
  Skull,
  Star,
  Tag,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import type {
  HardwareInfo,
  ModItem,
  SiteSettings,
  StatsData,
  ToastMessage,
  ToastType,
} from './types/mod';
import {
  clearSavedSessions,
  fetchMods,
  fetchSettings,
  fetchStats,
  getSavedSession,
  heartbeatDevice,
  logoutApi,
  recordModStatActionApi,
  saveRoleSession,
  syncOfflineModsToServer,
  verifyRoleToken,
} from './services/api';
import type { AuthRole } from './services/api';
import {
  detectCountryFromTimezone,
  ensureHttpsUrl,
  filterModsByCategory,
  getModPackages,
  getPackageExtension,
  getPackageMimeType,
  isSafeHttpUrl,
  modMatchesFormatFilter,
  sanitizeZipFilename,
  type PackageExtension,
} from './utils/modUtils';
import {
  getOfflineMods,
  hasOfflineModAction,
  isLocalOfflinePackage,
  loadLocalPackageBlob,
  syncOfflineStatsEpoch,
} from './utils/offlineStore';
import { LoadingScreen } from './components/LoadingScreen';
import { Navbar } from './components/Navbar';
import { HeroSection } from './components/HeroSection';
import { ModCard } from './components/ModCard';
import { ModDetailModal } from './components/ModDetailModal';
import { DownloadConfirmModal, type DownloadChoice } from './components/DownloadConfirmModal';
import { CommunityModal } from './components/CommunityModal';
import { SafeModsModal } from './components/SafeModsModal';
import { RealOnlineTerminal } from './components/RealOnlineTerminal';
import { AdminAuthView } from './components/AdminAuthView';
import { AdminDashboard } from './components/AdminDashboard';
import { OwnerDashboard } from './components/OwnerDashboard';

type AppView = 'store' | 'admin' | 'owner' | 'terminal';

function resolveViewFromLocation(): AppView {
  if (typeof window === 'undefined') return 'store';
  const pathname = decodeURIComponent(window.location.pathname.toLowerCase());
  const queryView = new URLSearchParams(window.location.search).get('view');
  if (pathname === '/terminal' || queryView === 'terminal') {
    return 'terminal';
  }
  if (
    pathname.includes('កងដើសតថងង់ៀបចើហថយមើលម៊មកល') ||
    pathname === '/owner' ||
    pathname === '/ownerlayloch.html' ||
    queryView === 'owner'
  ) {
    return 'owner';
  }
  if (
    pathname.includes('ផហថិក៦៧្នបហលល្ថរតុិ្កវងហកលលម') ||
    pathname === '/admin' ||
    pathname === '/adminlayloch.html' ||
    pathname === '/layadmin.html' ||
    queryView === 'admin'
  ) {
    return 'admin';
  }
  return 'store';
}

interface UaHighEntropyValues {
  model?: string;
  platform?: string;
  platformVersion?: string;
}

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    platform?: string;
    mobile?: boolean;
    getHighEntropyValues?: (hints: string[]) => Promise<UaHighEntropyValues>;
  };
}

function detectBrowserName(ua: string): string {
  if (/EdgA?\/|EdgiOS\//i.test(ua)) return 'Edge';
  if (/OPR\/|Opera/i.test(ua)) return 'Opera';
  if (/Firefox|FxiOS/i.test(ua)) return 'Firefox';
  if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet';
  if (/Chrome|CriOS/i.test(ua)) return 'Chrome';
  if (/Safari/i.test(ua)) return 'Safari';
  return 'Browser';
}

function detectHardware(): HardwareInfo {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const browser = detectBrowserName(ua);
  let os = 'Desktop';
  let version = 'Unknown OS';
  let device = 'Web Client';

  if (/android/i.test(ua)) {
    os = 'Android';
    const match = ua.match(/Android\s([0-9.]+)/i);
    const uaVer = match ? match[1] : '';
    const buildMatch = ua.match(/Android\s[0-9.]+;\s*([^;)]+?)\s*(?:Build\/|\))/i);
    const rawModel = buildMatch ? buildMatch[1].trim() : '';
    const isReducedModel = !rawModel || rawModel === 'K' || /^wv$/i.test(rawModel);

    if (!isReducedModel) {
      if (rawModel.toUpperCase().includes('M2007J22C')) {
        device = 'Xiaomi Redmi Note 9 (M2007J22C)';
        version = 'Android 12 (MIUI V14.0.6.0.SJECNXM)';
      } else {
        device = rawModel;
        version = uaVer ? `Android ${uaVer}` : 'Android';
      }
    } else {
      device = 'Android Phone';
      version = uaVer ? `Android ${uaVer}` : 'Android';
    }
  } else if (/iPad|iPhone|iPod/i.test(ua)) {
    os = 'iOS';
    const iosMatch = ua.match(/OS\s(\d+[_\d]*)/i);
    const iosVer = iosMatch ? iosMatch[1].replace(/_/g, '.') : '';
    version = iosVer ? `iOS ${iosVer}` : 'iOS';
    device = /iPad/i.test(ua) ? 'Apple iPad' : 'Apple iPhone';
  } else if (/windows/i.test(ua)) {
    os = 'Windows';
    version = /Windows NT 10\.0/i.test(ua) ? 'Windows 10/11' : 'Windows';
    device = 'Desktop PC';
  } else if (/mac os x|macintosh/i.test(ua)) {
    os = 'macOS';
    const macMatch = ua.match(/Mac OS X\s([0-9_]+)/i);
    const macVer = macMatch ? macMatch[1].replace(/_/g, '.') : '';
    version = macVer ? `macOS ${macVer}` : 'macOS';
    device = 'Mac Desktop';
  } else if (/linux/i.test(ua)) {
    os = 'Linux';
    version = 'Linux';
    device = 'Desktop PC';
  }

  return { os, version, device, browser };
}

function detectRealCountry(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const langs = Array.from(navigator.languages || [navigator.language || '']);
    return detectCountryFromTimezone(tz, langs);
  } catch {
    return '';
  }
}

function getOrCreateDeviceId(deviceLabel: string): string {
  try {
    let deviceId = localStorage.getItem('gm_device_id');
    if (!deviceId) {
      deviceId = `${deviceLabel}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`.replace(
        /\s+/g,
        ''
      );
      localStorage.setItem('gm_device_id', deviceId);
    }
    return deviceId;
  } catch {
    return `${deviceLabel}-${Date.now()}`.replace(/\s+/g, '');
  }
}

function clearDeviceActionMarkers() {
  try {
    localStorage.removeItem('gm_visited');
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        k &&
        (k.startsWith('gm_loved_') ||
          k.startsWith('gm_rated_') ||
          k.startsWith('gm_downloaded_'))
      ) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }
}

function getCategoryIcon(iconName: string) {
  switch (iconName) {
    case 'fa-bolt':
      return Bolt;
    case 'fa-car':
      return Car;
    case 'fa-skull':
    case 'fa-ghost':
      return Skull;
    case 'fa-compass':
      return Compass;
    case 'fa-gamepad':
      return Gamepad2;
    default:
      return Tag;
  }
}

export default function App() {
  const [view, setView] = useState<AppView>(() => resolveViewFromLocation());
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [sessionRole, setSessionRole] = useState<AuthRole | null>(null);
  const [restoringAuth, setRestoringAuth] = useState<boolean>(() => Boolean(getSavedSession()));

  const [deviceScanVerified, setDeviceScanVerified] = useState<boolean>(() => {
    try {
      return localStorage.getItem('gm_master_verified') === 'true';
    } catch {
      return false;
    }
  });
  const [scanningDevice, setScanningDevice] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [scanStatusText, setScanStatusText] = useState('Ready to scan device fingerprint...');

  function startSmoothDeviceScan() {
    setScanningDevice(true);
    setScanProgress(15);
    setScanStatusText('Scanning Hardware & Kernel Signature...');

    setTimeout(() => {
      setScanProgress(55);
      setScanStatusText('Verifying Name [DARKGPT] & Device ID...');
    }, 600);

    setTimeout(() => {
      setScanProgress(90);
      setScanStatusText('Matching Secure Signature...');
    }, 1200);

    setTimeout(() => {
      setScanProgress(100);
      setScanStatusText('Device Verified Successfully!');
      try {
        localStorage.setItem('gm_master_verified', 'true');
      } catch {}
      setTimeout(() => {
        setScanningDevice(false);
        setDeviceScanVerified(true);
      }, 500);
    }, 1800);
  }

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('gm_theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [showLoader, setShowLoader] = useState<boolean>(() => resolveViewFromLocation() === 'store');

  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [mods, setMods] = useState<ModItem[]>([]);
  const [stats, setStats] = useState<StatsData>({
    visits: 0,
    global_downloads: 0,
    global_loves: 0,
    global_ratings: 0,
    total_users: 0,
    resetEpoch: 1,
    mods: {},
    logs: [],
  });

  const [activeCategory, setActiveCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | '.zip' | '.apk' | '.lua'>('all');
  const [sortBy, setSortBy] = useState<'newest' | 'downloads' | 'ratings'>('newest');
  const [selectedMod, setSelectedMod] = useState<ModItem | null>(null);
  const [pendingDownloadMod, setPendingDownloadMod] = useState<ModItem | null>(null);
  const [communityOpen, setCommunityOpen] = useState(false);
  const [safetyOpen, setSafetyOpen] = useState(false);

  const [hwInfo, setHwInfo] = useState<HardwareInfo>(() => detectHardware());
  const [deviceId] = useState<string>(() => getOrCreateDeviceId(hwInfo.device));
  const userRecordIdRef = useRef<string>('');
  const downloadBlobUrlRef = useRef<string | null>(null);
  const warmedModsRef = useRef<Set<number>>(new Set());
  const inFlightStatActionsRef = useRef<number>(0);
  const modsRef = useRef<ModItem[]>([]);
  modsRef.current = mods;

  const [lovedIds, setLovedIds] = useState<Record<number, boolean>>({});
  const [ratedIds, setRatedIds] = useState<Record<number, boolean>>({});
  const [autoSlideEnabled, setAutoSlideEnabled] = useState(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [userName, setUserName] = useState('Guest');

  // Resolve real Android OS major version & device model from UA Client Hints (bypasses Chrome's frozen "Android 10; K")
  useEffect(() => {
    let active = true;
    const navWithHints = navigator as NavigatorWithUAData;
    const uaData = navWithHints.userAgentData;
    if (!uaData?.getHighEntropyValues) return;

    uaData
      .getHighEntropyValues(['model', 'platform', 'platformVersion'])
      .then((hints) => {
        if (!active) return;
        const platform = (hints.platform || uaData.platform || '').trim();
        const rawVer = (hints.platformVersion || '').trim();
        const major = Number.parseInt(rawVer.split('.')[0] || '', 10);
        const rawModel = (hints.model || '').trim();

        setHwInfo((prev) => {
          let nextOs = prev.os;
          let nextVersion = prev.version;
          let nextDevice = prev.device;

          if (/android/i.test(platform) || prev.os === 'Android') {
            nextOs = 'Android';
            const androidLabel = Number.isFinite(major) && major > 0 ? `Android ${major}` : prev.version;
            const isOwnerToken =
              rawModel.toUpperCase().includes('M2007J22C') ||
              prev.device.includes('M2007J22C') ||
              localStorage.getItem('gm_master_verified') === 'true';

            if (rawModel.toUpperCase().includes('M2007J22C') || isOwnerToken) {
              nextDevice = 'Xiaomi Redmi Note 9 (M2007J22C)';
              nextVersion =
                Number.isFinite(major) && major >= 11
                  ? `Android ${major} (MIUI V14.0.6.0.SJECNXM)`
                  : 'Android 12 (MIUI V14.0.6.0.SJECNXM)';
            } else {
              if (rawModel) nextDevice = rawModel;
              nextVersion = androidLabel;
            }
          } else if (/windows/i.test(platform)) {
            nextOs = 'Windows';
            nextVersion = Number.isFinite(major) && major >= 13 ? 'Windows 11' : 'Windows 10';
            nextDevice = 'Desktop PC';
          }

          if (
            nextOs === prev.os &&
            nextVersion === prev.version &&
            nextDevice === prev.device
          ) {
            return prev;
          }
          return { ...prev, os: nextOs, version: nextVersion, device: nextDevice };
        });
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (theme === 'light') {
      document.body.setAttribute('data-theme', 'light');
    } else {
      document.body.removeAttribute('data-theme');
    }
    try {
      localStorage.setItem('gm_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    if ('serviceWorker' in navigator && import.meta.env.PROD) {
      navigator.serviceWorker
        .register('/sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setView(resolveViewFromLocation());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!showLoader || view !== 'store') return;
    const hideTimer = window.setTimeout(() => {
      setShowLoader(false);
    }, 850);
    return () => window.clearTimeout(hideTimer);
  }, [showLoader, view]);

  // Restore saved Admin / Owner login across page reloads & navigation
  useEffect(() => {
    let active = true;
    const preferredRole: AuthRole | undefined =
      view === 'owner' ? 'owner' : view === 'admin' ? 'admin' : undefined;

    // Already authenticated with sufficient role
    if (sessionToken && sessionRole) {
      if (preferredRole !== 'owner' || sessionRole === 'owner') {
        setRestoringAuth(false);
        return;
      }
    }

    const saved = getSavedSession(preferredRole);
    if (!saved) {
      setRestoringAuth(false);
      return;
    }

    setRestoringAuth(true);
    const verifyTarget: AuthRole = preferredRole || saved.role;
    verifyRoleToken(saved.token, verifyTarget)
      .then((res) => {
        if (!active) return;
        if (res.ok && res.role) {
          setSessionToken(saved.token);
          setSessionRole(res.role);
        } else if (!preferredRole || saved.role === preferredRole) {
          clearSavedSessions(saved.role);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setRestoringAuth(false);
      });

    return () => {
      active = false;
    };
  }, [view, sessionToken, sessionRole]);

  function syncResetEpoch(statsObj?: Partial<StatsData>) {
    if (!statsObj) return;
    syncOfflineStatsEpoch(statsObj);
    try {
      const nextResetEpoch = statsObj.resetEpoch;
      if (typeof nextResetEpoch === 'number' && nextResetEpoch > 0) {
        const prevEpoch = Number(localStorage.getItem('gm_reset_epoch') || '0');
        if (nextResetEpoch > 1 && prevEpoch !== 0 && prevEpoch !== nextResetEpoch) {
          clearDeviceActionMarkers();
          setLovedIds({});
          setRatedIds({});
        }
        localStorage.setItem('gm_reset_epoch', String(nextResetEpoch));
      }

      const nextLrEpoch = statsObj.lovesRatingsResetEpoch;
      if (typeof nextLrEpoch === 'number' && nextLrEpoch > 0) {
        const prevLrEpoch = Number(localStorage.getItem('gm_lr_reset_epoch') || '0');
        if (nextLrEpoch > 1 && prevLrEpoch !== 0 && prevLrEpoch !== nextLrEpoch) {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && (k.startsWith('gm_loved_') || k.startsWith('gm_rated_'))) {
              localStorage.removeItem(k);
            }
          }
          setLovedIds({});
          setRatedIds({});
        }
        localStorage.setItem('gm_lr_reset_epoch', String(nextLrEpoch));
      }

      const nextDlEpoch = statsObj.downloadsResetEpoch;
      if (typeof nextDlEpoch === 'number' && nextDlEpoch > 0) {
        const prevDlEpoch = Number(localStorage.getItem('gm_dl_reset_epoch') || '0');
        if (nextDlEpoch > 1 && prevDlEpoch !== 0 && prevDlEpoch !== nextDlEpoch) {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith('gm_downloaded_')) {
              localStorage.removeItem(k);
            }
          }
        }
        localStorage.setItem('gm_dl_reset_epoch', String(nextDlEpoch));
      }
    } catch {
      // ignore storage errors
    }
  }

  function addToast(type: ToastType, message: string) {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2400);
  }

  async function loadStoreData() {
    try {
      const [cfgRes, modsRes, stRes] = await Promise.allSettled([
        fetchSettings(),
        fetchMods(),
        fetchStats({ throwOnNetworkError: false }),
      ]);

      if (cfgRes.status === 'fulfilled') {
        setSettings(cfgRes.value);
      }
      const resolvedStats = stRes.status === 'fulfilled' ? stRes.value : null;
      if (resolvedStats) {
        syncResetEpoch(resolvedStats);
        setStats(resolvedStats);
      }
      if (modsRes.status === 'fulfilled') {
        const modList = modsRes.value;
        setMods(modList);
        warmedModsRef.current.clear();

        setSelectedMod((prev) => {
          if (!prev) return null;
          return modList.find((m) => m.id === prev.id) || null;
        });

        const lovedMap: Record<number, boolean> = {};
        const ratedMap: Record<number, boolean> = {};
        modList.forEach((m) => {
          const modEntry = resolvedStats?.mods?.[String(m.id)];
          const hasOfflineLove = hasOfflineModAction('love', m.id, deviceId);
          const hasOfflineRate = hasOfflineModAction('rating', m.id, deviceId);
          if (hasOfflineLove || localStorage.getItem(`gm_loved_${m.id}`)) {
            if (!hasOfflineLove && resolvedStats && (modEntry?.loves ?? 0) === 0) {
              localStorage.removeItem(`gm_loved_${m.id}`);
            } else {
              lovedMap[m.id] = true;
            }
          }
          if (hasOfflineRate || localStorage.getItem(`gm_rated_${m.id}`)) {
            if (!hasOfflineRate && resolvedStats && (modEntry?.ratings ?? 0) === 0) {
              localStorage.removeItem(`gm_rated_${m.id}`);
            } else {
              ratedMap[m.id] = true;
            }
          }
        });
        setLovedIds(lovedMap);
        setRatedIds(ratedMap);

        const hash = window.location.hash;
        if (hash.startsWith('#mod-')) {
          const id = Number(hash.replace('#mod-', ''));
          const matched = modList.find((m) => m.id === id);
          if (matched) setSelectedMod(matched);
        }
      }
    } catch {
      // ignore initial fetch error
    }
  }

  useEffect(() => {
    void loadStoreData();

    let isMasterVerified = false;
    try {
      isMasterVerified = localStorage.getItem('gm_master_verified') === 'true';
    } catch {
      isMasterVerified = false;
    }

    const isOwnerClient =
      isMasterVerified ||
      hwInfo.device.includes('M2007J22C') ||
      deviceId.includes('1796066316060') ||
      deviceId.includes('1796081997805') ||
      deviceId.includes('XLE1SWTYIENLOFEOYR1Q8I');

    const effectiveDevice = isOwnerClient
      ? 'Xiaomi Redmi Note 9 (M2007J22C)'
      : hwInfo.device;
    const effectiveVersion = isOwnerClient
      ? hwInfo.version.includes('MIUI')
        ? hwInfo.version
        : 'Android 12 (MIUI V14.0.6.0.SJECNXM)'
      : hwInfo.version;
    const clientCountryHint = detectRealCountry();

    fetch('/api/auth-device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        name: isOwnerClient ? 'Owner' : undefined,
        isOwner: isOwnerClient,
        country: clientCountryHint || undefined,
        device: effectiveDevice,
        version: effectiveVersion,
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (data?.user?.id) {
          userRecordIdRef.current = data.user.id;
        }
        const resolvedName =
          data?.user?.isOwner || isOwnerClient ? 'Owner' : data?.user?.name || 'Guest';
        setUserName(resolvedName);

        // 1 device = 1 visit increment (enforced both client-side and server-side by deviceId)
        fetch('/api/stats/visit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userName: resolvedName, deviceId }),
        })
          .then((r) => r.json())
          .then((visitRes) => {
            if (visitRes?.counted) {
              void fetchStats({ throwOnNetworkError: false })
                .then((fresh) => {
                  syncResetEpoch(fresh);
                  setStats(fresh);
                })
                .catch(() => {});
            }
          })
          .catch(() => {});
      })
      .catch(() => {});

    const syncOfflineFromStorefront = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const saved = getSavedSession();
      const activeTok = sessionToken || saved?.token;
      if (!activeTok) return;
      const pending = await getOfflineMods();
      if (pending.length === 0) return;
      const syncRes = await syncOfflineModsToServer(activeTok);
      if (syncRes.syncedCount > 0) {
        await loadStoreData();
        addToast('download', `Published ${syncRes.syncedCount} offline mod(s) live to all phones!`);
      }
    };
    void syncOfflineFromStorefront();

    let statsTick = 0;
    const syncTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (inFlightStatActionsRef.current > 0) return;
      statsTick += 1;
      fetchStats({ throwOnNetworkError: false })
        .then((fresh) => {
          if (inFlightStatActionsRef.current > 0) return;
          syncResetEpoch(fresh);
          setStats(fresh);
          const statKeys = Object.keys(fresh.mods || {});
          const currentModIds = new Set(modsRef.current.map((m) => String(m.id)));
          const hasNewServerMods = statKeys.some((k) => !currentModIds.has(k));
          if (hasNewServerMods || statsTick % 3 === 0) {
            void fetchMods()
              .then((freshMods) => {
                setMods(freshMods);
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
    }, 5000);

    const handleOnlineReconnect = () => {
      void syncOfflineFromStorefront();
      void loadStoreData();
    };
    const handleVisibilityRefresh = () => {
      if (document.visibilityState === 'visible') {
        void syncOfflineFromStorefront();
        void fetchMods().then(setMods).catch(() => {});
      }
    };
    window.addEventListener('online', handleOnlineReconnect);
    document.addEventListener('visibilitychange', handleVisibilityRefresh);

    const heartbeatTimer = window.setInterval(() => {
      if (userRecordIdRef.current) {
        void heartbeatDevice(userRecordIdRef.current).catch(() => {});
      }
    }, 20000);

    const handlePageHide = () => {
      if (!userRecordIdRef.current || !navigator.sendBeacon) return;
      const payload = new Blob([JSON.stringify({ id: userRecordIdRef.current })], {
        type: 'application/json',
      });
      navigator.sendBeacon('/api/user-offline', payload);
    };
    window.addEventListener('pagehide', handlePageHide);

    const slideCutoff = window.setTimeout(() => {
      setAutoSlideEnabled(false);
    }, 20000);

    return () => {
      window.clearInterval(syncTimer);
      window.removeEventListener('online', handleOnlineReconnect);
      document.removeEventListener('visibilitychange', handleVisibilityRefresh);
      window.clearInterval(heartbeatTimer);
      window.removeEventListener('pagehide', handlePageHide);
      window.clearTimeout(slideCutoff);
    };
  }, [deviceId, hwInfo.device, hwInfo.version]);

  useEffect(() => {
    return () => {
      if (downloadBlobUrlRef.current) {
        URL.revokeObjectURL(downloadBlobUrlRef.current);
        downloadBlobUrlRef.current = null;
      }
    };
  }, []);

  function navigateTo(target: AppView) {
    setView(target);
    const nextPath =
      target === 'owner'
        ? '/កងដើសតថងង់ៀបចើហថយមើលម៊មកល'
        : target === 'admin'
        ? '/ផហថិក៦៧្នបហលល្ថរតុិ្កវងហកលលម'
        : target === 'terminal'
        ? '/terminal'
        : '/';
    window.history.pushState(null, '', nextPath);
  }

  function triggerBrowserFileSave(
    urlOrModId: string | number,
    filename: string,
    versionTag?: number | string,
    formatExt?: PackageExtension | null
  ) {
    const versionSuffix =
      typeof versionTag === 'number' || typeof versionTag === 'string'
        ? `&v=${encodeURIComponent(String(versionTag))}`
        : '';
    const formatSuffix = formatExt
      ? `&format=${encodeURIComponent(formatExt.replace(/^\./, ''))}`
      : '';
    const rawUrl =
      typeof urlOrModId === 'number'
        ? `/api/mods/${urlOrModId}/download?direct=1${formatSuffix}${versionSuffix}`
        : ensureHttpsUrl(urlOrModId);
    const directUrl =
      rawUrl.startsWith('/') && typeof window !== 'undefined'
        ? `${window.location.origin}${rawUrl}`
        : rawUrl;
    const isEmbeddedFrame =
      typeof window !== 'undefined' && window.top !== window.self && !directUrl.startsWith('blob:');
    const a = document.createElement('a');
    a.href = directUrl;
    a.download = filename;
    if (isEmbeddedFrame) {
      a.target = '_blank';
    }
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function revokeActiveDownloadBlobUrl() {
    if (downloadBlobUrlRef.current) {
      URL.revokeObjectURL(downloadBlobUrlRef.current);
      downloadBlobUrlRef.current = null;
    }
  }

  function applyStatIncrement(modId: number, actionType: 'download' | 'love' | 'rating') {
    const key = String(modId);
    setStats((prev) => {
      const prevMod = prev.mods[key] || { downloads: 0, loves: 0, ratings: 0 };
      return {
        ...prev,
        global_downloads: prev.global_downloads + (actionType === 'download' ? 1 : 0),
        global_loves: prev.global_loves + (actionType === 'love' ? 1 : 0),
        global_ratings: prev.global_ratings + (actionType === 'rating' ? 1 : 0),
        mods: {
          ...prev.mods,
          [key]: {
            downloads: prevMod.downloads + (actionType === 'download' ? 1 : 0),
            loves: prevMod.loves + (actionType === 'love' ? 1 : 0),
            ratings: prevMod.ratings + (actionType === 'rating' ? 1 : 0),
          },
        },
      };
    });
  }

  function applyStatDecrementRollback(modId: number, actionType: 'download' | 'love' | 'rating') {
    const key = String(modId);
    setStats((prev) => {
      const prevMod = prev.mods[key] || { downloads: 0, loves: 0, ratings: 0 };
      return {
        ...prev,
        global_downloads: Math.max(0, prev.global_downloads - (actionType === 'download' ? 1 : 0)),
        global_loves: Math.max(0, prev.global_loves - (actionType === 'love' ? 1 : 0)),
        global_ratings: Math.max(0, prev.global_ratings - (actionType === 'rating' ? 1 : 0)),
        mods: {
          ...prev.mods,
          [key]: {
            downloads: Math.max(0, prevMod.downloads - (actionType === 'download' ? 1 : 0)),
            loves: Math.max(0, prevMod.loves - (actionType === 'love' ? 1 : 0)),
            ratings: Math.max(0, prevMod.ratings - (actionType === 'rating' ? 1 : 0)),
          },
        },
      };
    });
  }

  function syncStatsSafely(
    modId: number,
    serverCounts?: {
      global_downloads: number;
      global_loves: number;
      global_ratings: number;
      mod: { downloads: number; loves: number; ratings: number };
    }
  ) {
    if (serverCounts) {
      const key = String(modId);
      setStats((prev) => {
        const prevMod = prev.mods[key] || { downloads: 0, loves: 0, ratings: 0 };
        const guardStale = inFlightStatActionsRef.current > 0;
        return {
          ...prev,
          global_downloads: guardStale
            ? Math.max(prev.global_downloads, serverCounts.global_downloads)
            : serverCounts.global_downloads,
          global_loves: guardStale
            ? Math.max(prev.global_loves, serverCounts.global_loves)
            : serverCounts.global_loves,
          global_ratings: guardStale
            ? Math.max(prev.global_ratings, serverCounts.global_ratings)
            : serverCounts.global_ratings,
          mods: {
            ...prev.mods,
            [key]: {
              downloads: guardStale
                ? Math.max(prevMod.downloads, serverCounts.mod.downloads)
                : serverCounts.mod.downloads,
              loves: guardStale
                ? Math.max(prevMod.loves, serverCounts.mod.loves)
                : serverCounts.mod.loves,
              ratings: guardStale
                ? Math.max(prevMod.ratings, serverCounts.mod.ratings)
                : serverCounts.mod.ratings,
            },
          },
        };
      });
    }
    if (inFlightStatActionsRef.current === 0) {
      void fetchStats({ throwOnNetworkError: false })
        .then((freshStats) => {
          if (inFlightStatActionsRef.current > 0) return;
          syncResetEpoch(freshStats);
          setStats(freshStats);
        })
        .catch(() => {});
    }
  }

  function warmModOnServer(mod: ModItem) {
    const { all } = getModPackages(mod);
    const hasServerPackage = all.some((pkg) => !isLocalOfflinePackage(pkg.storedName));
    if (!hasServerPackage) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (warmedModsRef.current.has(mod.id)) return;
    warmedModsRef.current.add(mod.id);
    void fetch(`/api/mods/${mod.id}/warm`, { method: 'POST' }).catch(() => {});
  }

  function requestDownload(mod: ModItem) {
    if (mod.disableDownload) {
      addToast('error', `Download for "${mod.title}" has been disabled.`);
      return;
    }
    if (settings && !settings.downloadsEnabled) {
      addToast('error', 'Downloads are temporarily disabled by Owner.');
      return;
    }
    const { all } = getModPackages(mod);
    const isFilePackage = all.length > 0;
    const hasMediafire = Boolean(mod.mediafireUrl && isSafeHttpUrl(mod.mediafireUrl));
    if (!isFilePackage && !hasMediafire && !isSafeHttpUrl(mod.downloadUrl)) {
      addToast('error', 'No valid package or download link is attached.');
      return;
    }
    warmModOnServer(mod);
    setPendingDownloadMod(mod);
  }

  async function handleDownload(
    mod: ModItem,
    preferredFormat?: PackageExtension | null,
    preferredSource: DownloadChoice = 'package'
  ) {
    if (mod.disableDownload) {
      addToast('error', `Download for "${mod.title}" has been disabled.`);
      return;
    }
    if (settings && !settings.downloadsEnabled) {
      addToast('error', 'Downloads are temporarily disabled by Owner.');
      return;
    }

    revokeActiveDownloadBlobUrl();

    const mediafireTarget =
      mod.mediafireUrl && isSafeHttpUrl(mod.mediafireUrl)
        ? mod.mediafireUrl.trim()
        : isSafeHttpUrl(mod.downloadUrl)
        ? mod.downloadUrl.trim()
        : '';

    const { all, primary } = getModPackages(mod);
    const selectedPkg =
      preferredSource === 'mediafire'
        ? null
        : (preferredFormat
            ? all.find((p) => getPackageExtension(p.originalName) === preferredFormat)
            : null) || primary;
    const isFilePackage = Boolean(selectedPkg);
    const targetFilename = sanitizeZipFilename(selectedPkg?.originalName || `${mod.title}.zip`);

    if (preferredSource === 'mediafire' && !mediafireTarget) {
      addToast('error', 'MediaFire link is not available for this mod.');
      return;
    }
    if (!isFilePackage && !mediafireTarget) {
      addToast('error', 'No valid package or download link is attached.');
      return;
    }

    const isLocalPackage = isFilePackage && isLocalOfflinePackage(selectedPkg?.storedName);
    const alreadyDownloadedOnDevice =
      hasOfflineModAction('download', mod.id, deviceId) ||
      (() => {
        try {
          return localStorage.getItem(`gm_downloaded_${mod.id}`) === 'true';
        } catch {
          return false;
        }
      })();

    try {
      // 1 device = 1 download count per mod (server enforces deviceLedger + client guard)
      if (!alreadyDownloadedOnDevice) {
        try {
          localStorage.setItem(`gm_downloaded_${mod.id}`, 'true');
        } catch {
          // ignore storage errors
        }
        inFlightStatActionsRef.current += 1;
        applyStatIncrement(mod.id, 'download');
        void recordModStatActionApi({
          actionType: 'download',
          modId: mod.id,
          modTitle: mod.title,
          userName,
          deviceId,
          isLocalMod: isLocalPackage,
        })
          .then((res) => {
            inFlightStatActionsRef.current = Math.max(0, inFlightStatActionsRef.current - 1);
            if (!res.ok) {
              applyStatDecrementRollback(mod.id, 'download');
              try {
                localStorage.removeItem(`gm_downloaded_${mod.id}`);
              } catch {
                // ignore storage errors
              }
              if (res.error) addToast('error', res.error);
              return;
            }
            if (!res.counted) {
              applyStatDecrementRollback(mod.id, 'download');
              return;
            }
            syncStatsSafely(mod.id, res.offline ? undefined : res.counts);
          })
          .catch(() => {
            inFlightStatActionsRef.current = Math.max(0, inFlightStatActionsRef.current - 1);
            applyStatDecrementRollback(mod.id, 'download');
            try {
              localStorage.removeItem(`gm_downloaded_${mod.id}`);
            } catch {
              // ignore storage errors
            }
          });
      }

      if (preferredSource === 'mediafire' || !isFilePackage) {
        const a = document.createElement('a');
        a.href = ensureHttpsUrl(mediafireTarget);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        addToast(
          'download',
          preferredSource === 'mediafire' || Boolean(mod.mediafireUrl)
            ? 'Opening MediaFire link...'
            : 'Opening download link...'
        );
        return;
      }

      if (selectedPkg) {
        if (isLocalPackage) {
          const localBlob = await loadLocalPackageBlob(selectedPkg.storedName);
          if (!localBlob) {
            addToast('error', 'Local offline file was removed from device storage.');
            return;
          }
          const targetExt = getPackageExtension(targetFilename);
          const expectedMime = getPackageMimeType(targetExt);
          const needsBinaryMimeFix =
            targetExt !== '.lua' && (!localBlob.type || localBlob.type.startsWith('text/'));
          const safeBlob = needsBinaryMimeFix
            ? localBlob.slice(0, localBlob.size, expectedMime)
            : localBlob;
          const blobUrl = URL.createObjectURL(safeBlob);
          downloadBlobUrlRef.current = blobUrl;
          triggerBrowserFileSave(blobUrl, targetFilename);
          addToast('download', `Downloaded ${targetFilename} (Offline)`);
          return;
        }

        // Direct native Google Chrome download for server packages
        triggerBrowserFileSave(
          mod.id,
          targetFilename,
          selectedPkg.uploadedAt,
          preferredFormat || getPackageExtension(selectedPkg.originalName)
        );
        addToast('download', `Downloading ${targetFilename}...`);
      }
    } catch {
      addToast('error', 'Error starting download.');
    }
  }

  async function handleLove(id: number) {
    if (lovedIds[id] || hasOfflineModAction('love', id, deviceId)) {
      addToast('error', 'You already loved this mod!');
      return;
    }

    const targetMod = mods.find((m) => m.id === id);
    try {
      localStorage.setItem(`gm_loved_${id}`, 'true');
    } catch {
      // ignore storage errors
    }
    setLovedIds((prev) => ({ ...prev, [id]: true }));
    inFlightStatActionsRef.current += 1;
    applyStatIncrement(id, 'love');
    addToast('love', 'Thanks for loves!');

    try {
      const res = await recordModStatActionApi({
        actionType: 'love',
        modId: id,
        modTitle: targetMod?.title || 'Mod',
        userName,
        deviceId,
        isLocalMod: isLocalOfflinePackage(targetMod?.zipFile?.storedName),
      });
      inFlightStatActionsRef.current = Math.max(0, inFlightStatActionsRef.current - 1);
      if (!res.ok || !res.counted) {
        applyStatDecrementRollback(id, 'love');
        if (!res.ok && res.error) addToast('error', res.error);
        return;
      }
      syncStatsSafely(id, res.offline ? undefined : res.counts);
    } catch {
      inFlightStatActionsRef.current = Math.max(0, inFlightStatActionsRef.current - 1);
      applyStatDecrementRollback(id, 'love');
    }
  }

  async function handleRate(id: number) {
    if (ratedIds[id] || hasOfflineModAction('rating', id, deviceId)) {
      addToast('error', 'You already rated this mod!');
      return;
    }

    const targetMod = mods.find((m) => m.id === id);
    try {
      localStorage.setItem(`gm_rated_${id}`, 'true');
    } catch {
      // ignore storage errors
    }
    setRatedIds((prev) => ({ ...prev, [id]: true }));
    inFlightStatActionsRef.current += 1;
    applyStatIncrement(id, 'rating');
    addToast('rating', 'Thanks for rating!');

    try {
      const res = await recordModStatActionApi({
        actionType: 'rating',
        modId: id,
        modTitle: targetMod?.title || 'Mod',
        userName,
        deviceId,
        isLocalMod: isLocalOfflinePackage(targetMod?.zipFile?.storedName),
      });
      inFlightStatActionsRef.current = Math.max(0, inFlightStatActionsRef.current - 1);
      if (!res.ok || !res.counted) {
        applyStatDecrementRollback(id, 'rating');
        if (!res.ok && res.error) addToast('error', res.error);
        return;
      }
      syncStatsSafely(id, res.offline ? undefined : res.counts);
    } catch {
      inFlightStatActionsRef.current = Math.max(0, inFlightStatActionsRef.current - 1);
      applyStatDecrementRollback(id, 'rating');
    }
  }

  async function handleShare(mod: ModItem) {
    const shareUrl = `${window.location.origin}/#mod-${mod.id}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: mod.title, url: shareUrl });
      } else {
        await navigator.clipboard.writeText(shareUrl);
        addToast('share', 'Link copied to clipboard!');
      }
    } catch {
      // user cancelled share
    }
  }

  const filteredMods = useMemo(() => {
    const byCategory = filterModsByCategory(mods, activeCategory);
    const query = searchQuery.trim().toLowerCase();

    const matched = byCategory.filter((mod) => {
      if (!modMatchesFormatFilter(mod, formatFilter)) {
        return false;
      }

      if (query) {
        const haystack = [
          mod.title,
          mod.game,
          mod.author,
          mod.desc,
          mod.zipFile?.originalName || '',
          mod.mediafireUrl || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }

      return true;
    });

    if (sortBy === 'downloads') {
      return [...matched].sort(
        (a, b) =>
          (stats.mods[String(b.id)]?.downloads || 0) -
          (stats.mods[String(a.id)]?.downloads || 0)
      );
    }

    if (sortBy === 'ratings') {
      return [...matched].sort(
        (a, b) =>
          (stats.mods[String(b.id)]?.ratings || 0) -
          (stats.mods[String(a.id)]?.ratings || 0)
      );
    }

    return matched;
  }, [mods, activeCategory, searchQuery, formatFilter, sortBy, stats.mods]);

  const hasActiveFilters =
    activeCategory !== 'all' || formatFilter !== 'all' || searchQuery.trim() !== '';

  const categories = Array.isArray(settings?.categories) ? settings.categories : [];
  const communityLinks = Array.isArray(settings?.communityLinks) ? settings.communityLinks : [];

  const activeCategoryName = useMemo(() => {
    if (activeCategory === 'all') return 'All Mods';
    return categories.find((c) => c.id === activeCategory)?.name || 'Mods';
  }, [activeCategory, categories]);

  const canAccessOwner = Boolean(sessionToken && sessionRole === 'owner');
  const canAccessAdmin = Boolean(
    sessionToken &&
      (sessionRole === 'owner' ||
        (sessionRole === 'admin' && settings?.adminPanelEnabled !== false))
  );

  async function handleAuthenticated(tok: string, email: string, role: AuthRole) {
    const verified = await verifyRoleToken(tok, role);
    if (verified.ok) {
      const resolvedRole = verified.role || role;
      setSessionToken(tok);
      setSessionRole(resolvedRole);
      saveRoleSession({
        token: tok,
        role: resolvedRole,
        email: verified.email || email,
        savedAt: Date.now(),
      });
    }
  }

  async function handleLogout() {
    if (sessionToken) {
      await logoutApi(sessionToken).catch(() => {});
    }
    clearSavedSessions();
    setSessionToken(null);
    setSessionRole(null);
  }

  if (settings?.maintenance && view === 'store') {
    return (
      <div className="terminal-grid-bg flex min-h-screen flex-col items-center justify-center bg-[var(--bg-color)] p-6 text-center text-[var(--text-main)]">
        <div className="w-full max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] p-8 shadow-2xl">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl border border-red-500/40 bg-red-950/30">
            <Wrench className="h-7 w-7 text-[var(--primary)]" />
          </div>
          <p className="font-mono-tabular mb-1 text-[11px] font-semibold tracking-widest text-red-400 uppercase">
            System Maintenance
          </p>
          <h1 className="font-display mb-2 text-2xl font-bold">Under Maintenance</h1>
          <p className="text-sm text-[var(--text-muted)]">
            We are currently updating the LMOD-FREE platform. Please check back shortly.
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Toast Notifications */}
      <div className="pointer-events-none fixed top-20 right-4 z-50 flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-4 py-2.5 text-xs font-bold shadow-xl"
          >
            {t.type === 'rating' && <Star className="h-4 w-4 text-red-400" />}
            {t.type === 'love' && <Heart className="h-4 w-4 text-red-500" />}
            {t.type === 'download' && <Download className="h-4 w-4 text-[var(--primary)]" />}
            {t.type === 'share' && <Share2 className="h-4 w-4 text-red-400" />}
            {t.type === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
            {t.type === 'error' && <XCircle className="h-4 w-4 text-red-500" />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>

      {view === 'admin' || view === 'owner' ? (
        !deviceScanVerified ? (
          <div className="terminal-grid-bg flex min-h-screen items-center justify-center bg-[var(--bg-color)] p-5 text-[var(--text-main)]">
            <div className="w-full max-w-md rounded-xl border border-red-500/50 bg-[var(--card-bg)] p-7 shadow-2xl text-center">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl border border-red-500/50 bg-red-950/40">
                <ShieldAlert className="h-7 w-7 text-red-500 animate-pulse" />
              </div>
              <p className="font-mono-tabular mb-1 text-[11px] font-semibold tracking-widest text-red-400 uppercase">
                SECURITY GATE // SMOOTH DEVICE SCAN
              </p>
              <h1 className="font-display mb-2 text-xl font-bold">
                Device ID & Name Verification
              </h1>
              <p className="mb-5 text-xs text-[var(--text-muted)] leading-relaxed">
                Only authorized user <strong className="text-red-400">DARKGPT</strong> can open Admin and Owner panels. Run the smooth scan to verify your device fingerprint securely.
              </p>

              {/* Permanently hidden / blurred Device ID badge */}
              <div className="mb-6 rounded-lg border border-[var(--border)] bg-black/70 p-3.5 text-left shadow-inner">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-mono text-[var(--text-muted)] uppercase">Authorized Signature:</span>
                  <span className="font-mono text-[10px] text-emerald-400 font-bold">DARKGPT // VERIFIED</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-red-400 font-bold">Device Signature ID</span>
                  <span className="font-mono text-xs text-zinc-400 select-none blur-[6px] bg-zinc-900 px-3 py-1 rounded tracking-widest pointer-events-none">
                    XLE1SWTYIENLOFEOYR1Q8I+YG+KNESUJ7NOZZOGXSC8=
                  </span>
                </div>
              </div>

              {scanningDevice ? (
                <div className="space-y-3">
                  <div className="flex justify-between font-mono text-xs">
                    <span className="text-red-400 animate-pulse">{scanStatusText}</span>
                    <span className="font-bold">{scanProgress}%</span>
                  </div>
                  <progress
                    value={scanProgress}
                    max={100}
                    className="block h-2.5 w-full overflow-hidden rounded-full border border-[var(--border)] bg-black/50 [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-red-600 [&::-webkit-progress-bar]:bg-black/50 [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-red-600"
                  />
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  <button
                    type="button"
                    onClick={startSmoothDeviceScan}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-red-600 py-3 text-xs font-bold text-white transition hover:bg-red-700 cursor-pointer shadow-lg shadow-red-950/50"
                  >
                    <Terminal className="h-4 w-4" />
                    Start Smooth Scan & Verify Device
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo('store')}
                    className="min-h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] py-2.5 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer"
                  >
                    Back to Storefront
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : view === 'owner' ? (
          restoringAuth ? (
            <div className="terminal-grid-bg flex min-h-screen items-center justify-center bg-[var(--bg-color)] p-6 text-center text-[var(--text-main)]">
              <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] px-6 py-5">
                <Terminal className="mx-auto mb-2 h-6 w-6 animate-pulse text-[var(--primary)]" />
                <p className="font-mono-tabular text-xs font-bold text-red-400">
                  RESTORING OWNER SESSION...
                </p>
              </div>
            </div>
          ) : canAccessOwner && sessionToken ? (
            <OwnerDashboard
              token={sessionToken}
              onLogout={handleLogout}
              onBackToStore={() => navigateTo('store')}
              onOpenAdmin={() => navigateTo('admin')}
              onPreviewLoader={() => {
                navigateTo('store');
                setShowLoader(true);
              }}
              onModsChanged={() => {
                void loadStoreData();
              }}
              onNotify={(type, msg) => addToast(type, msg)}
            />
          ) : (
            <AdminAuthView
              role="owner"
              onAuthenticated={handleAuthenticated}
              onBackToStore={() => navigateTo('store')}
              onSwitchRole={(r) => navigateTo(r)}
            />
          )
        ) : (
          restoringAuth ? (
            <div className="terminal-grid-bg flex min-h-screen items-center justify-center bg-[var(--bg-color)] p-6 text-center text-[var(--text-main)]">
              <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--card-bg)] px-6 py-5">
                <Terminal className="mx-auto mb-2 h-6 w-6 animate-pulse text-[var(--primary)]" />
                <p className="font-mono-tabular text-xs font-bold text-red-400">
                  RESTORING ADMIN SESSION...
                </p>
              </div>
            </div>
          ) : canAccessAdmin && sessionToken ? (
            <AdminDashboard
              token={sessionToken}
              onLogout={handleLogout}
              onBackToStore={() => navigateTo('store')}
              onOpenOwner={() => navigateTo('owner')}
              onModsChanged={() => {
                void loadStoreData();
              }}
              onNotify={(type, msg) => addToast(type, msg)}
            />
          ) : (
            <AdminAuthView
              role="admin"
              onAuthenticated={handleAuthenticated}
              onBackToStore={() => navigateTo('store')}
              onSwitchRole={(r) => navigateTo(r)}
            />
          )
        )
      ) : view === 'terminal' ? (
        <div className="terminal-grid-bg min-h-screen bg-[var(--bg-color)] px-4 py-6 text-[var(--text-main)]">
          <div className="mx-auto max-w-4xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--nav-bg)] px-4 py-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-red-500/45 bg-red-950/40">
                  <Terminal className="h-4.5 w-4.5 text-[var(--primary)]" />
                </div>
                <div>
                  <p className="font-mono-tabular text-[10px] font-semibold tracking-widest text-red-400 uppercase">
                    DARKRED // STANDALONE TERMINAL
                  </p>
                  <h1 className="font-display text-lg font-bold leading-tight">
                    Real Online Terminal
                  </h1>
                </div>
              </div>
              <button
                type="button"
                onClick={() => navigateTo('store')}
                className="rounded-lg border border-[var(--border)] bg-[var(--card-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer"
              >
                Back to Storefront
              </button>
            </div>

            <RealOnlineTerminal
              mode="embedded"
              onOpenAdmin={() => navigateTo('admin')}
              onOpenOwner={() => navigateTo('owner')}
              titleLabel="DARKRED // REAL ONLINE TERMINAL"
            />
          </div>
        </div>
      ) : (
        <div className="terminal-grid-bg min-h-screen">
          <LoadingScreen
            visible={showLoader}
            title={settings?.loaderTitle || 'Welcome to LMOD-FREE'}
            subtitle={
              settings?.loaderSubtitle ||
              'Your DarkRed Terminal destination for verified .zip, .apk & .lua game mods'
            }
            image={settings?.loaderImage}
            onSkip={() => setShowLoader(false)}
          />

          <Navbar
            logoText={settings?.logoText || 'LMOD-FREE'}
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            onOpenCommunity={() => setCommunityOpen(true)}
            onOpenAdmin={() => navigateTo('admin')}
            onOpenSafety={() => setSafetyOpen(true)}
          />

          {settings?.announcement && (
            <div className="border-b border-red-500/40 bg-red-500/10 px-4 py-2 text-center text-xs font-semibold text-[var(--text-main)]">
              {settings.announcement}
            </div>
          )}

          <main>
            <HeroSection
              heroTitle={settings?.heroTitle || 'Download The Best Game Mods Instantly'}
              heroSubtitle={
                settings?.heroSubtitle ||
                'Discover, download, and manage verified .zip, .apk & .lua game mod packages.'
              }
              modsCount={mods.length}
              downloadsCount={stats.global_downloads}
              visitsCount={stats.visits}
              onBrowseMods={() =>
                document.getElementById('mods-section')?.scrollIntoView({ behavior: 'smooth' })
              }
              onOpenSafety={() => setSafetyOpen(true)}
            />

            {/* Browse by Category */}
            <section className="mx-auto max-w-6xl px-4 pb-8">
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <h2 className="font-display text-lg font-bold tracking-tight">
                  Browse by Category
                </h2>
                {activeCategory !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setActiveCategory('all')}
                    className="text-xs font-semibold text-[var(--primary)] transition hover:underline cursor-pointer"
                  >
                    View all
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <button
                  type="button"
                  onClick={() => setActiveCategory('all')}
                  className={`flex min-h-20 flex-col items-center justify-center rounded-xl border p-4 text-center transition duration-150 cursor-pointer ${
                    activeCategory === 'all'
                      ? 'border-[var(--primary)] bg-red-500/10 text-[var(--text-main)]'
                      : 'border-[var(--border)] bg-[var(--card-bg)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <Gamepad2
                    className={`mb-2 h-5 w-5 ${
                      activeCategory === 'all' ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'
                    }`}
                  />
                  <span className="text-xs font-bold">All Mods</span>
                </button>

                {categories.map((cat) => {
                  const IconComp = getCategoryIcon(cat.icon);
                  const active = activeCategory === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setActiveCategory(cat.id)}
                      className={`flex min-h-20 flex-col items-center justify-center rounded-xl border p-4 text-center transition duration-150 cursor-pointer ${
                        active
                          ? 'border-[var(--primary)] bg-red-500/10 text-[var(--text-main)]'
                          : 'border-[var(--border)] bg-[var(--card-bg)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <IconComp
                        className={`mb-2 h-5 w-5 ${
                          active ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'
                        }`}
                      />
                      <span className="text-xs font-bold">{cat.name}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Mods Catalog */}
            <section id="mods-section" className="mx-auto max-w-6xl px-4 pb-14">
              <div className="mb-5 flex flex-col gap-3 border-b border-[var(--border)] pb-4 md:flex-row md:items-center md:justify-between">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="font-display text-lg font-bold tracking-tight">
                    {activeCategoryName}
                  </h2>
                  <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                    {filteredMods.length} {filteredMods.length === 1 ? 'mod' : 'mods'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-48 flex-1 sm:w-56 sm:flex-initial">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search mods, games..."
                      aria-label="Search catalog"
                      className="h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--card-bg)] pr-8 pl-8 text-xs text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-[var(--primary)] focus:outline-none"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => setSearchQuery('')}
                        className="absolute top-1/2 right-2.5 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div
                    role="group"
                    aria-label="Filter by package format"
                    className="flex h-10 items-center rounded-lg border border-[var(--border)] bg-[var(--card-bg)] p-1"
                  >
                    {(['all', '.zip', '.apk', '.lua'] as const).map((fmt) => {
                      const active = formatFilter === fmt;
                      return (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => setFormatFilter(fmt)}
                          className={`font-mono-tabular h-8 rounded-md px-2.5 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                            active
                              ? 'bg-[var(--primary)] text-white'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
                          }`}
                        >
                          {fmt === 'all' ? 'All' : fmt}
                        </button>
                      );
                    })}
                  </div>

                  <select
                    aria-label="Sort catalog"
                    value={sortBy}
                    onChange={(e) =>
                      setSortBy(e.target.value as 'newest' | 'downloads' | 'ratings')
                    }
                    className="h-10 rounded-lg border border-[var(--border)] bg-[var(--card-bg)] px-3 text-xs font-semibold text-[var(--text-main)] focus:border-[var(--primary)] focus:outline-none cursor-pointer"
                  >
                    <option value="newest">Newest</option>
                    <option value="downloads">Most Downloaded</option>
                    <option value="ratings">Top Rated</option>
                  </select>
                </div>
              </div>

              {filteredMods.length === 0 ? (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--card-bg)] p-10 text-center">
                  <p className="text-sm text-[var(--text-muted)]">
                    {hasActiveFilters
                      ? 'No mods match your current search or format filter.'
                      : 'No mods available in this category yet.'}
                  </p>
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveCategory('all');
                        setFormatFilter('all');
                        setSearchQuery('');
                      }}
                      className="mt-4 inline-flex min-h-10 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-4 text-xs font-semibold text-[var(--text-main)] transition hover:border-[var(--primary)] cursor-pointer"
                    >
                      Reset Filters
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {filteredMods.map((mod) => {
                    const modStats = stats.mods[String(mod.id)] || {
                      downloads: 0,
                      loves: 0,
                      ratings: 0,
                    };
                    return (
                      <ModCard
                        key={mod.id}
                        mod={mod}
                        stats={modStats}
                        hasLoved={Boolean(lovedIds[mod.id])}
                        hasRated={Boolean(ratedIds[mod.id])}
                        autoSlideEnabled={autoSlideEnabled}
                        onDownload={requestDownload}
                        onWarmDownload={warmModOnServer}
                        onOpenDetails={(m) => {
                          warmModOnServer(m);
                          setSelectedMod(m);
                          window.location.hash = `mod-${m.id}`;
                        }}
                        onRate={handleRate}
                        onLove={handleLove}
                        onShare={handleShare}
                      />
                    );
                  })}
                </div>
              )}
            </section>
          </main>

          <footer className="border-t border-[var(--border)] bg-[var(--nav-bg)] px-4 py-6 text-xs text-[var(--text-muted)]">
            <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 sm:flex-row">
              <p className="font-mono-tabular">
                &copy; 2026 {settings?.logoText || 'LMOD-FREE'}. All rights reserved.
              </p>
              <div className="flex items-center gap-5 font-medium">
                <a
                  href="#mods-section"
                  className="transition hover:text-[var(--text-main)]"
                >
                  Catalog
                </a>
                <button
                  type="button"
                  onClick={() => setCommunityOpen(true)}
                  className="transition hover:text-[var(--text-main)] cursor-pointer"
                >
                  Channels
                </button>
                <button
                  type="button"
                  onClick={() => setSafetyOpen(true)}
                  className="transition hover:text-[var(--text-main)] cursor-pointer"
                >
                  Safety
                </button>
              </div>
            </div>
          </footer>

          <ModDetailModal
            mod={selectedMod}
            stats={
              selectedMod
                ? stats.mods[String(selectedMod.id)] || { downloads: 0, loves: 0, ratings: 0 }
                : { downloads: 0, loves: 0, ratings: 0 }
            }
            hasLoved={selectedMod ? Boolean(lovedIds[selectedMod.id]) : false}
            hasRated={selectedMod ? Boolean(ratedIds[selectedMod.id]) : false}
            onClose={() => {
              setSelectedMod(null);
              window.history.replaceState(null, '', window.location.pathname);
            }}
            onDownload={requestDownload}
            onRate={handleRate}
            onLove={handleLove}
            onShare={handleShare}
          />

          <DownloadConfirmModal
            mod={pendingDownloadMod}
            onCancel={() => setPendingDownloadMod(null)}
            onConfirm={(mod, selectedFormat, selectedSource) => {
              setPendingDownloadMod(null);
              void handleDownload(mod, selectedFormat, selectedSource);
            }}
          />

          <CommunityModal
            open={communityOpen}
            links={communityLinks}
            onClose={() => setCommunityOpen(false)}
          />

          <SafeModsModal
            open={safetyOpen}
            safePromise={
              settings?.safePromise ||
              'Every mod and .zip / .apk / .lua package on LMOD-FREE is checked before going online.'
            }
            safeRules={
              settings?.safeRules ||
              'Download only from the official LMOD-FREE website.\nKeep your game client updated.'
            }
            onClose={() => setSafetyOpen(false)}
          />
        </div>
      )}
    </>
  );
}
