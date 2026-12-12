export interface ZipPackageMeta {
  storedName: string;
  originalName: string;
  sizeBytes: number;
  sizeFormatted: string;
  entryCount: number;
  entriesPreview: string[];
  uploadedAt: number;
  sha256?: string;
}

export type ModBadge = 'NEW' | 'TRENDING' | 'FEATURED' | 'POPULAR';

export interface ModItem {
  id: number;
  title: string;
  game: string;
  category: string;
  desc: string;
  img: string;
  images: string[];
  author: string;
  version: string;
  size: string;
  badge?: ModBadge;
  features: string[];
  youtubeUrl?: string;
  videoUrl?: string;
  downloadUrl: string;
  mediafireUrl?: string;
  zipFile?: ZipPackageMeta | null;
  extraZipFile?: ZipPackageMeta | null;
  disableDownload?: boolean;
}

export interface CategoryItem {
  id: string;
  name: string;
  icon: string;
}

export interface CommunityLink {
  id?: string;
  name: string;
  url: string;
  icon?: string;
  color?: string;
  image?: string;
}

export interface SiteSettings {
  maintenance: boolean;
  registrationOpen: boolean;
  downloadsEnabled: boolean;
  adminPanelEnabled: boolean;
  announcement: string;
  logoText: string;
  heroTitle: string;
  heroSubtitle: string;
  loaderTitle: string;
  loaderSubtitle: string;
  loaderImage?: string;
  safePromise: string;
  safeRules: string;
  categories: CategoryItem[];
  communityLinks: CommunityLink[];
}

export interface ModStatsEntry {
  downloads: number;
  loves: number;
  ratings: number;
}

export interface ActivityLogItem {
  type: 'download' | 'love' | 'rating' | 'visit' | 'login' | 'register' | 'upload';
  time: string;
  msg: string;
}

export interface DeviceActionLedger {
  visitedDevices: string[];
  downloadedByDevice: Record<string, string[]>;
  lovedByDevice: Record<string, string[]>;
  ratedByDevice: Record<string, string[]>;
}

export interface StatsData {
  visits: number;
  global_downloads: number;
  global_loves: number;
  global_ratings: number;
  total_users: number;
  resetEpoch?: number;
  visitsResetEpoch?: number;
  downloadsResetEpoch?: number;
  lovesRatingsResetEpoch?: number;
  mods: Record<string, ModStatsEntry>;
  logs: ActivityLogItem[];
  deviceLedger?: DeviceActionLedger;
}

export interface UserDevice {
  id: string;
  deviceId: string;
  name: string;
  country: string;
  device: string;
  version: string;
  online: boolean;
  isBlocked: boolean;
  lastSeen: number;
  isOwner?: boolean;
}

export interface TerminalStatusResponse {
  onlineCount: number;
  totalDevices: number;
  dbBackend: 'mongodb' | 'memory' | 'local';
  dbConfigured?: boolean;
  persistentStorage?: boolean;
  lastDbError?: string | null;
  lastDbSyncAt?: number | null;
  uptimeSec: number;
  visits: number;
  downloads: number;
  loves: number;
  ratings: number;
  modsCount: number;
  onlineDevices: Array<{
    name: string;
    device: string;
    version: string;
    country: string;
    lastSeen: number;
  }>;
  logs: ActivityLogItem[];
}

export interface HealthStatusResponse {
  ok: boolean;
  service: string;
  db: 'mongodb' | 'memory' | 'local';
  dbConfigured: boolean;
  persistentStorage: boolean;
  lastDbError: string | null;
  lastDbSyncAt: number | null;
  uptimeSec: number;
}

export interface HardwareInfo {
  os: string;
  version: string;
  device: string;
  browser: string;
}

export type ToastType = 'rating' | 'love' | 'download' | 'share' | 'error' | 'success';

export interface ToastMessage {
  id: number;
  type: ToastType;
  message: string;
}
