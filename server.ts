import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import zlib from 'node:zlib';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { GridFSBucket, MongoClient } from 'mongodb';
import type { Collection, Db, MongoClientOptions } from 'mongodb';
import multer from 'multer';
import type {
  CommunityLink,
  ModItem,
  SiteSettings,
  StatsData,
  UserDevice,
  ZipPackageMeta,
} from './src/types/mod.ts';
import {
  MAX_ZIP_UPLOAD_BYTES,
  addPendingStatDelta,
  applyPendingStatDeltasToStats,
  buildZipArchive,
  createEmptyDeviceLedger,
  createEmptyPendingStatDeltas,
  ensureDeviceLedger,
  findZipEocd,
  formatFileSize,
  getPackageExtension,
  getPackageMimeType,
  hasPendingStatDeltas,
  isSafeHttpUrl,
  isZipMagicBytes,
  normalizeExternalDownloadUrl,
  normalizeModStatsEntry,
  normalizeModStatsMap,
  normalizeMongoConnectionUri,
  normalizePackageFilename,
  parseCentralDirectoryEntries,
  recordUniqueDeviceModAction,
  recordUniqueDeviceVisit,
  sanitizeZipFilename,
  stripMongoUriQueryPositions,
  validateModInput,
  isOwnerDevice,
} from './src/utils/modUtils.ts';
import type { PendingStatDeltas, ZipBuildEntry } from './src/utils/modUtils.ts';

function resolveServerPort(): number {
  const portArgIdx = process.argv.findIndex((arg) => arg === '--port' || arg === '-p');
  if (portArgIdx !== -1 && process.argv[portArgIdx + 1]) {
    const parsed = Number(process.argv[portArgIdx + 1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
  }
  const eqPortArg = process.argv.find((arg) => arg.startsWith('--port='));
  if (eqPortArg) {
    const parsed = Number(eqPortArg.slice('--port='.length));
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
  }
  return Number(process.env.PORT || 3000);
}

const PORT = resolveServerPort();
const ROOT_DIR = process.cwd();

function isDirWritable(dirPath: string): boolean {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probe = path.resolve(dirPath, `.write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

const requestedUploadsDir = process.env.UPLOADS_DIR?.trim()
  ? path.resolve(process.env.UPLOADS_DIR.trim())
  : path.resolve(ROOT_DIR, 'uploads');

function resolveWritableUploadsDir(preferred: string): string {
  if (isDirWritable(preferred)) {
    return preferred;
  }
  const fallback = path.resolve(ROOT_DIR, 'uploads');
  console.warn(
    `UPLOADS_DIR "${preferred}" is not writable; falling back to "${fallback}".`
  );
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

const UPLOADS_DIR = resolveWritableUploadsDir(requestedUploadsDir);

type AuthRole = 'admin' | 'owner';

interface CredentialRecord {
  email: string;
  salt: string;
  passwordHash: string;
  createdAt: number;
}

interface CredentialsFile {
  admin?: CredentialRecord;
  owner?: CredentialRecord;
}

interface DatabaseSchema {
  settings: SiteSettings;
  mods: ModItem[];
  stats: StatsData;
  users: UserDevice[];
}

interface SessionPayload {
  jti: string;
  email: string;
  role: AuthRole;
  exp: number;
}

function resolveTokenSecret(): string {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length > 0) {
    return process.env.JWT_SECRET.trim();
  }
  return crypto.randomBytes(32).toString('hex');
}

const TOKEN_SECRET = resolveTokenSecret();

const revokedTokens = new Set<string>();
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

interface MongoGlobalStateDoc {
  _id: string;
  schemaVersion?: number;
  updatedAt?: number;
  data: {
    settings: SiteSettings;
    stats: StatsData;
    mods?: ModItem[];
    users?: UserDevice[];
  };
}

interface MongoModDoc {
  _id: string;
  order: number;
  data: ModItem;
}

interface MongoUserDoc {
  _id: string;
  order: number;
  data: UserDevice;
}

let mongoClient: MongoClient | null = null;
let mongoDb: Db | null = null;
let mongoStateColl: Collection<MongoGlobalStateDoc> | null = null;
let mongoModsColl: Collection<MongoModDoc> | null = null;
let mongoUsersColl: Collection<MongoUserDoc> | null = null;
let mongoCredsColl: Collection<{ _id: string; data: CredentialsFile }> | null = null;
let mongoGridFs: GridFSBucket | null = null;
let dbBackend: 'mongodb' | 'memory' = 'memory';
let lastDbError: string | null = null;
let lastDbSyncAt: number | null = null;
let mongoConnectingPromise: Promise<boolean> | null = null;
let mongoReconnectTimer: NodeJS.Timeout | null = null;
let mongoFlushPromise: Promise<void> | null = null;
let mongoRetryTimer: NodeJS.Timeout | null = null;
let mongoRetryDelayMs = 3000;
let dirtyState = false;
let dirtyStatsOverwrite = false;
let dirtyMods = false;
let dirtyUsers = false;
let localMutationsBeforeDb = 0;
let pendingStatDeltas: PendingStatDeltas = createEmptyPendingStatDeltas();
let credentialsCache: CredentialsFile = {};

function createInitialDatabase(): DatabaseSchema {
  return {
    settings: {
      maintenance: false,
      registrationOpen: true,
      downloadsEnabled: true,
      adminPanelEnabled: true,
      announcement: '',
      logoText: 'LMOD-FREE',
      heroTitle: 'Download The Best Game Mods Instantly',
      heroSubtitle:
        'Discover, download, and manage verified .zip game mod packages for your favorite titles.',
      loaderTitle: 'Welcome to LMOD-FREE',
      loaderSubtitle: 'Your DarkRed Terminal destination for verified .zip game mods',
      loaderImage: '',
      safePromise:
        "Every mod on LMOD-FREE is made or reviewed by Loch's team before it goes online. They are safe to use: no virus, no malware, no spyware, and nothing that steals your data. Our mods never ask for your passwords, your bank details or any payment.",
      safeRules:
        'Download only from this website or our official Telegram channels.\nNever type your game, Google or Telegram password into a mod menu.\nDon\'t download "the same mod" from random links or videos.\nUse mods in online games at your own risk. A game can ban accounts.',
      categories: [
        { id: 'action', name: 'Action', icon: 'fa-bolt' },
        { id: 'racing', name: 'Racing', icon: 'fa-car' },
        { id: 'rpg', name: 'RPG / Fantasy', icon: 'fa-dragon' },
      ],
      communityLinks: [
        {
          id: '1',
          name: 'Mods Channel',
          url: 'https://t.me/ChiefMods',
          icon: 'fa-telegram',
          color: '#dc2626',
          image: '',
        },
        {
          id: '2',
          name: 'YouTube Showcase',
          url: 'https://youtube.com/@lmod',
          icon: 'fa-youtube',
          color: '#ef4444',
          image: '',
        },
      ],
    },
    mods: [],
    stats: {
      visits: 0,
      global_downloads: 0,
      global_loves: 0,
      global_ratings: 0,
      total_users: 0,
      resetEpoch: 1,
      visitsResetEpoch: 1,
      downloadsResetEpoch: 1,
      lovesRatingsResetEpoch: 1,
      mods: {},
      logs: [],
      deviceLedger: createEmptyDeviceLedger(),
    },
    users: [],
  };
}

function normalizeDatabase(raw: DatabaseSchema): DatabaseSchema {
  const defaults = createInitialDatabase();
  if (!raw.settings || typeof raw.settings !== 'object') {
    raw.settings = defaults.settings;
  } else {
    raw.settings = {
      ...defaults.settings,
      ...raw.settings,
      categories: Array.isArray(raw.settings.categories)
        ? raw.settings.categories
        : defaults.settings.categories,
      communityLinks: Array.isArray(raw.settings.communityLinks)
        ? raw.settings.communityLinks
        : defaults.settings.communityLinks,
    };
  }
  if (!raw.stats) {
    raw.stats = defaults.stats;
  }
  raw.stats.deviceLedger = ensureDeviceLedger(raw.stats.deviceLedger);
  if (typeof raw.stats.resetEpoch !== 'number') {
    raw.stats.resetEpoch = 1;
  }
  if (typeof raw.stats.visitsResetEpoch !== 'number') {
    raw.stats.visitsResetEpoch = 1;
  }
  if (typeof raw.stats.downloadsResetEpoch !== 'number') {
    raw.stats.downloadsResetEpoch = 1;
  }
  if (typeof raw.stats.lovesRatingsResetEpoch !== 'number') {
    raw.stats.lovesRatingsResetEpoch = 1;
  }
  if (!Array.isArray(raw.mods)) raw.mods = [];
  if (!Array.isArray(raw.users)) raw.users = [];
  else {
    for (const u of raw.users) {
      if (isOwnerDevice(u)) {
        u.name = 'Owner';
        u.isOwner = true;
        u.isBlocked = false;
        if (!u.device || u.device === 'Android Phone') {
          u.device = 'Xiaomi Redmi Note 9 (M2007J22C)';
        }
        if (
          !u.version ||
          u.version === 'Android 10' ||
          u.version === 'Android 10 (MIUI V14.0.6.0.SJECNXM)' ||
          u.version === 'Unknown OS'
        ) {
          u.version = 'Android 12 (MIUI V14.0.6.0.SJECNXM)';
        }
      }
    }
    raw.users.sort((a, b) => {
      const aIs = isOwnerDevice(a);
      const bIs = isOwnerDevice(b);
      if (aIs && !bIs) return -1;
      if (!aIs && bIs) return 1;
      return 0;
    });
  }
  if (!Array.isArray(raw.stats.logs)) raw.stats.logs = [];
  raw.stats.visits = Math.max(0, Math.floor(Number(raw.stats.visits) || 0));
  raw.stats.global_downloads = Math.max(0, Math.floor(Number(raw.stats.global_downloads) || 0));
  raw.stats.global_loves = Math.max(0, Math.floor(Number(raw.stats.global_loves) || 0));
  raw.stats.global_ratings = Math.max(0, Math.floor(Number(raw.stats.global_ratings) || 0));
  raw.stats.mods = normalizeModStatsMap(raw.stats.mods);
  return raw;
}

let db: DatabaseSchema = createInitialDatabase();

function hasMeaningfulData(candidate: DatabaseSchema): boolean {
  return (
    candidate.mods.length > 0 ||
    candidate.stats.visits > 0 ||
    candidate.stats.global_downloads > 0 ||
    candidate.stats.global_loves > 0 ||
    candidate.stats.global_ratings > 0 ||
    candidate.users.length > 0
  );
}

function capUsersForStorage(users: UserDevice[]): UserDevice[] {
  if (users.length <= 2000) return users;
  const owners = users.filter((u) => isOwnerDevice(u));
  const guests = users
    .filter((u) => !isOwnerDevice(u))
    .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0))
    .slice(0, Math.max(0, 2000 - owners.length));
  return [...owners, ...guests];
}

function buildCompactStatePayload(snapshot: DatabaseSchema): MongoGlobalStateDoc['data'] {
  const ledger = ensureDeviceLedger(snapshot.stats.deviceLedger);
  if (ledger.visitedDevices.length > 20_000) {
    ledger.visitedDevices = ledger.visitedDevices.slice(-20_000);
  }
  return {
    settings: snapshot.settings,
    stats: {
      ...snapshot.stats,
      logs: Array.isArray(snapshot.stats.logs) ? snapshot.stats.logs.slice(0, 60) : [],
      deviceLedger: ledger,
    },
  };
}

function mergeMemoryMutationsIntoRemoteDb(
  remoteSnap: DatabaseSchema,
  memSnap: DatabaseSchema,
  statDeltas: PendingStatDeltas = pendingStatDeltas
): DatabaseSchema {
  const remoteModIds = new Set(remoteSnap.mods.map((m) => m.id));
  const extraMemMods = memSnap.mods.filter((m) => !remoteModIds.has(m.id));
  const mergedMods = [...extraMemMods, ...remoteSnap.mods];

  const statsWithDeltas = applyPendingStatDeltasToStats(remoteSnap.stats, statDeltas);

  const remoteLedger = ensureDeviceLedger(remoteSnap.stats.deviceLedger);
  const memLedger = ensureDeviceLedger(memSnap.stats.deviceLedger);
  const mergedVisited = Array.from(
    new Set([...remoteLedger.visitedDevices, ...memLedger.visitedDevices])
  ).slice(-20_000);

  const mergeActionMap = (
    a: Record<string, string[]>,
    b: Record<string, string[]>
  ): Record<string, string[]> => {
    const out: Record<string, string[]> = { ...a };
    for (const [dev, list] of Object.entries(b)) {
      const existing = Array.isArray(out[dev]) ? out[dev] : [];
      out[dev] = Array.from(new Set([...existing, ...(Array.isArray(list) ? list : [])]));
    }
    return out;
  };

  const userMap = new Map<string, UserDevice>();
  for (const u of [...remoteSnap.users, ...memSnap.users]) {
    const prev = userMap.get(u.deviceId || u.id);
    if (!prev || (u.lastSeen || 0) > (prev.lastSeen || 0)) {
      userMap.set(u.deviceId || u.id, u);
    }
  }
  const mergedUsers = capUsersForStorage(Array.from(userMap.values()));

  return normalizeDatabase({
    settings: remoteSnap.settings,
    mods: mergedMods,
    stats: {
      visits: Math.max(remoteSnap.stats.visits || 0, memSnap.stats.visits || 0),
      global_downloads: Math.max(
        statsWithDeltas.global_downloads,
        remoteSnap.stats.global_downloads || 0
      ),
      global_loves: Math.max(
        statsWithDeltas.global_loves,
        remoteSnap.stats.global_loves || 0
      ),
      global_ratings: Math.max(
        statsWithDeltas.global_ratings,
        remoteSnap.stats.global_ratings || 0
      ),
      total_users: mergedUsers.length,
      resetEpoch: Math.max(remoteSnap.stats.resetEpoch || 1, memSnap.stats.resetEpoch || 1),
      visitsResetEpoch: Math.max(
        remoteSnap.stats.visitsResetEpoch || 1,
        memSnap.stats.visitsResetEpoch || 1
      ),
      downloadsResetEpoch: Math.max(
        remoteSnap.stats.downloadsResetEpoch || 1,
        memSnap.stats.downloadsResetEpoch || 1
      ),
      lovesRatingsResetEpoch: Math.max(
        remoteSnap.stats.lovesRatingsResetEpoch || 1,
        memSnap.stats.lovesRatingsResetEpoch || 1
      ),
      mods: statsWithDeltas.mods,
      logs: [...memSnap.stats.logs, ...remoteSnap.stats.logs].slice(0, 60),
      deviceLedger: {
        visitedDevices: mergedVisited,
        downloadedByDevice: mergeActionMap(
          remoteLedger.downloadedByDevice,
          memLedger.downloadedByDevice
        ),
        lovedByDevice: mergeActionMap(remoteLedger.lovedByDevice, memLedger.lovedByDevice),
        ratedByDevice: mergeActionMap(remoteLedger.ratedByDevice, memLedger.ratedByDevice),
      },
    },
    users: mergedUsers,
  });
}

async function syncCredentialsWithMongoDb(): Promise<void> {
  if (!mongoCredsColl) return;
  const existingCreds = await mongoCredsColl.findOne({ _id: 'auth' });
  if (!existingCreds && (credentialsCache.admin || credentialsCache.owner)) {
    await mongoCredsColl.updateOne(
      { _id: 'auth' },
      { $set: { data: credentialsCache } },
      { upsert: true }
    );
  } else if (existingCreds?.data) {
    const mergedCreds: CredentialsFile = {
      admin: existingCreds.data.admin || credentialsCache.admin,
      owner: existingCreds.data.owner || credentialsCache.owner,
    };
    credentialsCache = mergedCreds;
    if (
      (mergedCreds.admin && !existingCreds.data.admin) ||
      (mergedCreds.owner && !existingCreds.data.owner)
    ) {
      await mongoCredsColl.updateOne(
        { _id: 'auth' },
        { $set: { data: mergedCreds } },
        { upsert: true }
      );
    }
  }
}

function resolveMongoDbUri(): string | null {
  return normalizeMongoConnectionUri(process.env.MONGODB_URL || process.env.MONGODB_URI);
}

function sanitizeDbErrorMessage(msg: string): string {
  return msg.replace(/((?:mongodb|darkred)(?:\+srv)?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1***:***@');
}

function createMongoClientWithSanitizedUri(
  uri: string,
  extraOptions?: Partial<MongoClientOptions>
): MongoClient {
  let currentUri = uri;
  const clientOptions: MongoClientOptions = {
    serverSelectionTimeoutMS: 5_000,
    connectTimeoutMS: 5_000,
    family: 4,
    autoSelectFamily: false,
    ...extraOptions,
  };

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return new MongoClient(currentUri, clientOptions);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const posMatch = msg.match(/unsupported options,\s*at position:\s*([0-9,\s]+)/i);
      if (posMatch) {
        const positions = posMatch[1]
          .split(',')
          .map((n) => Number(n.trim()))
          .filter((n) => Number.isInteger(n) && n > 0);
        const nextUri = stripMongoUriQueryPositions(currentUri, positions);
        if (nextUri !== currentUri) {
          console.warn(
            `Stripped unsupported MONGODB_URL query option(s) at position: ${positions.join(', ')}`
          );
          currentUri = nextUri;
          continue;
        }
      }
      throw err;
    }
  }

  return new MongoClient(currentUri, clientOptions);
}

async function connectMongoClientWithTlsFallback(uri: string): Promise<MongoClient> {
  let primaryClient = createMongoClientWithSanitizedUri(uri);
  try {
    await primaryClient.connect();
    return primaryClient;
  } catch (primaryErr) {
    await primaryClient.close().catch(() => {});
    const primaryMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    if (!/ssl alert|tlsv1 alert|ssl3_read_bytes|err_ssl_/i.test(primaryMsg)) {
      throw primaryErr;
    }

    const compatClient = createMongoClientWithSanitizedUri(uri, {
      secureContext: tls.createSecureContext({
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
        secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
      }),
    });
    try {
      await compatClient.connect();
      console.warn('MONGODB_URL connected using TLSv1.2 + SSL_OP_LEGACY_SERVER_CONNECT fallback.');
      return compatClient;
    } catch (compatErr) {
      await compatClient.close().catch(() => {});
      throw compatErr;
    }
  }
}

async function initMongoDbIfConfigured(): Promise<boolean> {
  if (dbBackend === 'mongodb' && mongoClient && mongoStateColl && mongoModsColl && mongoUsersColl) {
    return true;
  }
  if (mongoConnectingPromise) {
    return mongoConnectingPromise;
  }

  const uri = resolveMongoDbUri();
  if (!uri) {
    dbBackend = 'memory';
    return false;
  }

  mongoConnectingPromise = (async () => {
    let client: MongoClient | null = null;
    try {
      client = await connectMongoClientWithTlsFallback(uri);
      const database = client.db();
      const stateColl = database.collection<MongoGlobalStateDoc>('lmod_state');
      const modsColl = database.collection<MongoModDoc>('lmod_mods');
      const usersColl = database.collection<MongoUserDoc>('lmod_users');
      const credsColl = database.collection<{ _id: string; data: CredentialsFile }>('lmod_credentials');
      const bucket = new GridFSBucket(database, { bucketName: 'lmod_packages' });

      const [stateDoc, modDocs, userDocs] = await Promise.all([
        stateColl.findOne({ _id: 'global' }),
        modsColl.find({}).sort({ order: 1 }).toArray(),
        usersColl.find({}).sort({ order: 1 }).toArray(),
      ]);

      const remoteMods =
        modDocs.length > 0
          ? modDocs.map((d) => d.data)
          : Array.isArray(stateDoc?.data?.mods)
          ? stateDoc!.data.mods
          : [];
      const remoteUsers =
        userDocs.length > 0
          ? userDocs.map((d) => d.data)
          : Array.isArray(stateDoc?.data?.users)
          ? stateDoc!.data.users
          : [];

      if (stateDoc?.data || remoteMods.length > 0 || remoteUsers.length > 0) {
        const remoteSnap = normalizeDatabase({
          settings: stateDoc?.data?.settings || createInitialDatabase().settings,
          stats: stateDoc?.data?.stats || createInitialDatabase().stats,
          mods: remoteMods,
          users: remoteUsers,
        });

        if (!hasMeaningfulData(remoteSnap) && hasMeaningfulData(db)) {
          dirtyState = true;
          dirtyStatsOverwrite = true;
          dirtyMods = true;
          dirtyUsers = true;
        } else if (
          hasPendingStatDeltas(pendingStatDeltas) ||
          localMutationsBeforeDb > 0 ||
          hasMeaningfulData(db)
        ) {
          db = mergeMemoryMutationsIntoRemoteDb(remoteSnap, db, pendingStatDeltas);
          dirtyState = true;
          if (hasPendingStatDeltas(pendingStatDeltas)) {
            dirtyStatsOverwrite = true;
          }
          dirtyMods = true;
          dirtyUsers = true;
        } else {
          db = remoteSnap;
        }

        if (
          stateDoc?.data &&
          (!stateDoc.data.stats?.mods || typeof stateDoc.data.stats.mods !== 'object')
        ) {
          dirtyState = true;
          dirtyStatsOverwrite = true;
        }
      } else if (hasMeaningfulData(db)) {
        dirtyState = true;
        dirtyStatsOverwrite = true;
        dirtyMods = true;
        dirtyUsers = true;
      }

      if (mongoClient && mongoClient !== client) {
        await mongoClient.close().catch(() => {});
      }

      mongoClient = client;
      mongoDb = database;
      mongoStateColl = stateColl;
      mongoModsColl = modsColl;
      mongoUsersColl = usersColl;
      mongoCredsColl = credsColl;
      mongoGridFs = bucket;
      dbBackend = 'mongodb';
      lastDbError = null;
      lastDbSyncAt = Date.now();
      localMutationsBeforeDb = 0;
      pendingStatDeltas = createEmptyPendingStatDeltas();

      await syncCredentialsWithMongoDb().catch((err) => {
        console.warn(
          'MONGODB_URL credential sync warning:',
          sanitizeDbErrorMessage(err instanceof Error ? err.message : String(err))
        );
      });

      if (dirtyState || dirtyMods || dirtyUsers) {
        void flushMongoWrites();
      }
      void ensureUploadsBackedUpToGridFs();
      void warmAllPackagesIntoRam();
      return true;
    } catch (err) {
      if (client) {
        await client.close().catch(() => {});
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      lastDbError = sanitizeDbErrorMessage(rawMsg);
      dbBackend = 'memory';
      if (/ssl alert number 80|tlsv1 alert internal error/i.test(lastDbError)) {
        console.warn(
          'MONGODB_URL TLS handshake rejected (SSL alert 80). Verify MongoDB Atlas Network Access allows 0.0.0.0/0 for Render and cluster is active:',
          lastDbError
        );
      } else {
        console.warn('MONGODB_URL unavailable (in-memory only, db.json disabled):', lastDbError);
      }
      scheduleDbReconnectLoop();
      return false;
    } finally {
      mongoConnectingPromise = null;
    }
  })();

  return mongoConnectingPromise;
}

function scheduleDbReconnectLoop(): void {
  const uri = resolveMongoDbUri();
  if (!uri || mongoReconnectTimer || dbBackend === 'mongodb') return;
  mongoReconnectTimer = setInterval(() => {
    if (dbBackend === 'mongodb') {
      if (mongoReconnectTimer) {
        clearInterval(mongoReconnectTimer);
        mongoReconnectTimer = null;
      }
      return;
    }
    void initMongoDbIfConfigured();
  }, 15_000);
}

function scheduleDbRetry(): void {
  if (mongoRetryTimer) return;
  mongoRetryTimer = setTimeout(() => {
    mongoRetryTimer = null;
    if (dirtyState || dirtyMods || dirtyUsers) {
      void flushMongoWrites();
    }
  }, mongoRetryDelayMs);
  mongoRetryDelayMs = Math.min(15_000, mongoRetryDelayMs * 2);
}

async function flushMongoWrites(): Promise<void> {
  if (mongoFlushPromise) return mongoFlushPromise;

  mongoFlushPromise = (async () => {
    while (dirtyState || dirtyMods || dirtyUsers) {
      if (dbBackend !== 'mongodb' || !mongoStateColl || !mongoModsColl || !mongoUsersColl) {
        const reconnected = await initMongoDbIfConfigured();
        if (!reconnected) {
          scheduleDbRetry();
          return;
        }
      }

      const syncState = dirtyState;
      const syncStatsOverwrite = dirtyStatsOverwrite;
      const syncMods = dirtyMods;
      const syncUsers = dirtyUsers;
      dirtyState = false;
      dirtyStatsOverwrite = false;
      dirtyMods = false;
      dirtyUsers = false;

      try {
        if (syncState && mongoStateColl) {
          const compactPayload = buildCompactStatePayload(db);
          if (syncStatsOverwrite) {
            await mongoStateColl.updateOne(
              { _id: 'global' },
              {
                $set: {
                  schemaVersion: 2,
                  updatedAt: Date.now(),
                  data: compactPayload,
                },
              },
              { upsert: true }
            );
          } else {
            await mongoStateColl.updateOne(
              { _id: 'global' },
              {
                $set: {
                  schemaVersion: 2,
                  updatedAt: Date.now(),
                  'data.settings': compactPayload.settings,
                  'data.stats.visits': compactPayload.stats.visits,
                  'data.stats.total_users': compactPayload.stats.total_users,
                  'data.stats.resetEpoch': compactPayload.stats.resetEpoch ?? 1,
                  'data.stats.visitsResetEpoch': compactPayload.stats.visitsResetEpoch ?? 1,
                  'data.stats.downloadsResetEpoch': compactPayload.stats.downloadsResetEpoch ?? 1,
                  'data.stats.lovesRatingsResetEpoch':
                    compactPayload.stats.lovesRatingsResetEpoch ?? 1,
                  'data.stats.logs': compactPayload.stats.logs,
                  'data.stats.deviceLedger': compactPayload.stats.deviceLedger,
                },
                $setOnInsert: {
                  'data.stats.global_downloads': compactPayload.stats.global_downloads,
                  'data.stats.global_loves': compactPayload.stats.global_loves,
                  'data.stats.global_ratings': compactPayload.stats.global_ratings,
                  'data.stats.mods': compactPayload.stats.mods,
                },
              },
              { upsert: true }
            );
          }
        }

        if (syncMods && mongoModsColl) {
          const modsSnapshot = [...db.mods];
          const modIds = modsSnapshot.map((m) => String(m.id));
          if (modsSnapshot.length > 0) {
            await mongoModsColl.bulkWrite(
              modsSnapshot.map((mod, idx) => ({
                replaceOne: {
                  filter: { _id: String(mod.id) },
                  replacement: { _id: String(mod.id), order: idx, data: mod },
                  upsert: true,
                },
              })),
              { ordered: false }
            );
          }
          await mongoModsColl.deleteMany(
            modIds.length > 0 ? { _id: { $nin: modIds } } : {}
          );
        }

        if (syncUsers && mongoUsersColl) {
          const cappedUsers = capUsersForStorage(db.users);
          db.users = cappedUsers;
          db.stats.total_users = cappedUsers.length;
          const userIds = cappedUsers.map((u) => u.id);
          if (cappedUsers.length > 0) {
            await mongoUsersColl.bulkWrite(
              cappedUsers.map((user, idx) => ({
                replaceOne: {
                  filter: { _id: user.id },
                  replacement: { _id: user.id, order: idx, data: user },
                  upsert: true,
                },
              })),
              { ordered: false }
            );
          }
          await mongoUsersColl.deleteMany(
            userIds.length > 0 ? { _id: { $nin: userIds } } : {}
          );
        }

        lastDbSyncAt = Date.now();
        lastDbError = null;
        mongoRetryDelayMs = 3000;
      } catch (err) {
        const msg = sanitizeDbErrorMessage(err instanceof Error ? err.message : String(err));
        lastDbError = msg;
        console.error('MONGODB_URL sync error (will retry):', msg);
        if (syncState) dirtyState = true;
        if (syncStatsOverwrite) dirtyStatsOverwrite = true;
        if (syncMods) dirtyMods = true;
        if (syncUsers) dirtyUsers = true;
        const isQuotaOrDocError = /quota|exceeds maximum|document too large|16793600/i.test(msg);
        if (isQuotaOrDocError) {
          void pruneOrphanedGridFsPackages();
        } else {
          dbBackend = 'memory';
          scheduleDbReconnectLoop();
        }
        scheduleDbRetry();
        return;
      }
    }
  })().finally(() => {
    mongoFlushPromise = null;
  });

  return mongoFlushPromise;
}

function saveDb(
  scopes: { state?: boolean; mods?: boolean; users?: boolean; statsOverwrite?: boolean } = {}
) {
  const markAll =
    scopes.state === undefined && scopes.mods === undefined && scopes.users === undefined;
  db.users = capUsersForStorage(db.users);
  db.stats.total_users = db.users.length;
  const ledger = ensureDeviceLedger(db.stats.deviceLedger);
  if (ledger.visitedDevices.length > 20_000) {
    ledger.visitedDevices = ledger.visitedDevices.slice(-20_000);
  }
  db.stats.deviceLedger = ledger;

  if (markAll || scopes.state) dirtyState = true;
  if (scopes.statsOverwrite) dirtyStatsOverwrite = true;
  if (markAll || scopes.mods) dirtyMods = true;
  if (markAll || scopes.users) dirtyUsers = true;

  if (dbBackend !== 'mongodb') {
    localMutationsBeforeDb += 1;
    return;
  }

  void flushMongoWrites();
}

function loadCredentialsFile(): CredentialsFile {
  return credentialsCache;
}

function saveCredentialsFile(creds: CredentialsFile) {
  credentialsCache = creds;
  if (mongoCredsColl && dbBackend === 'mongodb') {
    void mongoCredsColl
      .updateOne({ _id: 'auth' }, { $set: { data: creds } }, { upsert: true })
      .catch((err) => {
        console.error(
          'Failed to sync credentials to MONGODB_URL:',
          sanitizeDbErrorMessage(err instanceof Error ? err.message : String(err))
        );
      });
  }
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getEnvCredentials(role: AuthRole): { configured: boolean; email: string; password: string } {
  if (role === 'owner') {
    const pass = (process.env.OWNER_PASSWORD || process.env.OWNER_PASS || '').trim();
    const email = (process.env.OWNER_EMAIL || 'owner@lmod.local').trim().toLowerCase();
    return { configured: pass.length > 0, email, password: pass };
  }
  const pass = (process.env.ADMIN_PASSWORD || process.env.ADMIN_PASS || '').trim();
  const email = (process.env.ADMIN_EMAIL || 'admin@lmod.local').trim().toLowerCase();
  return { configured: pass.length > 0, email, password: pass };
}

function signSessionToken(email: string, role: AuthRole): string {
  const payload: SessionPayload = {
    jti: crypto.randomUUID(),
    email,
    role,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  if (!safeEqualString(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SessionPayload;
    if (!payload.jti || !payload.role || !payload.exp || payload.exp < Date.now()) {
      return null;
    }
    if (revokedTokens.has(payload.jti)) return null;
    return payload;
  } catch {
    return null;
  }
}

function isSafeImageOrUrl(raw: string, allowDataImage = false): boolean {
  if (!raw || typeof raw !== 'string') return false;
  if (allowDataImage && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(raw)) {
    return true;
  }
  return isSafeHttpUrl(raw);
}

function cleanupUnreferencedZip(storedName: string | undefined) {
  if (!storedName) return;
  const stillReferenced = db.mods.some(
    (m) =>
      (m.zipFile && m.zipFile.storedName === storedName) ||
      (m.extraZipFile && m.extraZipFile.storedName === storedName)
  );
  if (stillReferenced) return;

  const safeName = path.basename(storedName);
  evictHotPackage(safeName);
  const resolved = path.resolve(UPLOADS_DIR, safeName);
  if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch {
      // ignore cleanup error
    }
  }

  if (mongoGridFs && dbBackend === 'mongodb') {
    void mongoGridFs
      .find({ filename: safeName })
      .toArray()
      .then((files) => Promise.all(files.map((f) => mongoGridFs!.delete(f._id))))
      .catch(() => {});
  }
}

let pruningGridFsPromise: Promise<void> | null = null;
function pruneOrphanedGridFsPackages(): Promise<void> {
  if (!mongoGridFs || dbBackend !== 'mongodb') return Promise.resolve();
  if (pruningGridFsPromise) return pruningGridFsPromise;

  const referenced = new Set<string>();
  for (const mod of db.mods) {
    if (mod.zipFile?.storedName && !mod.zipFile.storedName.startsWith('local-idb:')) {
      referenced.add(path.basename(mod.zipFile.storedName));
    }
    if (mod.extraZipFile?.storedName && !mod.extraZipFile.storedName.startsWith('local-idb:')) {
      referenced.add(path.basename(mod.extraZipFile.storedName));
    }
  }

  pruningGridFsPromise = (async () => {
    try {
      const files = await mongoGridFs!.find({}).toArray();
      const orphans = files.filter((f) => f.filename && !referenced.has(f.filename));
      if (orphans.length > 0) {
        await Promise.all(orphans.map((f) => mongoGridFs!.delete(f._id).catch(() => {})));
      }
    } catch {
      // ignore pruning errors
    }
  })().finally(() => {
    pruningGridFsPromise = null;
  });

  return pruningGridFsPromise;
}

function pushLog(type: DatabaseSchema['stats']['logs'][number]['type'], msg: string) {
  db.stats.logs.unshift({
    type,
    time: new Date().toLocaleTimeString(),
    msg,
  });
  if (db.stats.logs.length > 60) {
    db.stats.logs = db.stats.logs.slice(0, 60);
  }
}

function getBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice('Bearer '.length).trim();
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const token = getBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const session = verifySessionToken(token);
  if (!session) {
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }
  if (!db.settings.adminPanelEnabled && session.role !== 'owner') {
    res.status(403).json({ error: 'Admin panel has been disabled by the Owner.' });
    return;
  }
  (req as Request & { authSession?: SessionPayload }).authSession = session;
  next();
}

function requireOwner(req: Request, res: Response, next: NextFunction) {
  const token = getBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Owner authentication required.' });
    return;
  }
  const session = verifySessionToken(token);
  if (!session) {
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }
  if (session.role !== 'owner') {
    res.status(403).json({ error: 'Owner privileges required.' });
    return;
  }
  (req as Request & { authSession?: SessionPayload }).authSession = session;
  next();
}

const pendingGridFsUploads = new Map<string, Promise<void>>();
const pendingGridFsWarms = new Map<string, Promise<void>>();

const HOT_PACKAGE_MAX_FILE_BYTES = 16 * 1024 * 1024; // Cache files <= 16 MB in RAM
const HOT_PACKAGE_MAX_TOTAL_BYTES = 64 * 1024 * 1024; // 64 MB total RAM cache cap

interface HotPackageEntry {
  buf: Buffer;
  size: number;
  lastModified: string;
  br?: Buffer;
  gz?: Buffer;
}

const hotPackageCache = new Map<string, HotPackageEntry>();
let hotPackageTotalBytes = 0;

function evictHotPackage(safeBasename: string) {
  const existing = hotPackageCache.get(safeBasename);
  if (existing) {
    hotPackageTotalBytes = Math.max(0, hotPackageTotalBytes - existing.size);
    hotPackageCache.delete(safeBasename);
  }
}

function setHotPackage(safeBasename: string, buf: Buffer, mtimeMs = Date.now()) {
  if (buf.byteLength > HOT_PACKAGE_MAX_FILE_BYTES) return;
  evictHotPackage(safeBasename);
  while (
    hotPackageTotalBytes + buf.byteLength > HOT_PACKAGE_MAX_TOTAL_BYTES &&
    hotPackageCache.size > 0
  ) {
    const oldestKey = hotPackageCache.keys().next().value;
    if (!oldestKey) break;
    evictHotPackage(oldestKey);
  }
  const entry: HotPackageEntry = {
    buf,
    size: buf.byteLength,
    lastModified: new Date(mtimeMs).toUTCString(),
  };
  if (safeBasename.toLowerCase().endsWith('.lua') && buf.byteLength >= 128 && buf.byteLength <= 4 * 1024 * 1024) {
    try {
      entry.br = zlib.brotliCompressSync(buf, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
      entry.gz = zlib.gzipSync(buf, { level: 6 });
    } catch {
      // ignore compression error
    }
  }
  hotPackageCache.set(safeBasename, entry);
  hotPackageTotalBytes += buf.byteLength;
}

function getHotPackage(safeBasename: string): HotPackageEntry | null {
  const hit = hotPackageCache.get(safeBasename);
  if (!hit) return null;
  // Refresh LRU order
  hotPackageCache.delete(safeBasename);
  hotPackageCache.set(safeBasename, hit);
  return hit;
}

function warmGridFsToDiskBackground(safeBasename: string, resolvedPath: string): Promise<void> {
  if (!mongoGridFs || dbBackend !== 'mongodb') return Promise.resolve();
  if (!resolvedPath.startsWith(UPLOADS_DIR + path.sep)) return Promise.resolve();
  const existing = pendingGridFsWarms.get(safeBasename);
  if (existing) return existing;
  if (fs.existsSync(resolvedPath)) return Promise.resolve();

  const task = new Promise<void>((resolve) => {
    const tmpPath = `${resolvedPath}.warm`;
    let settled = false;
    const finishOnce = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      const diskOut = fs.createWriteStream(tmpPath);
      const gridStream = mongoGridFs!.openDownloadStreamByName(safeBasename);
      const chunks: Buffer[] = [];
      let totalMem = 0;

      gridStream.on('data', (chunk: Buffer) => {
        if (totalMem >= 0 && totalMem + chunk.byteLength <= HOT_PACKAGE_MAX_FILE_BYTES) {
          chunks.push(chunk);
          totalMem += chunk.byteLength;
        } else {
          totalMem = -1;
          chunks.length = 0;
        }
      });
      gridStream.on('error', () => {
        if (!diskOut.destroyed) diskOut.destroy();
        fs.promises.unlink(tmpPath).catch(() => {});
        finishOnce();
      });
      diskOut.on('error', () => {
        if (!gridStream.destroyed) gridStream.destroy();
        fs.promises.unlink(tmpPath).catch(() => {});
        finishOnce();
      });
      diskOut.on('finish', () => {
        if (settled) {
          fs.promises.unlink(tmpPath).catch(() => {});
          return;
        }
        if (totalMem > 0 && chunks.length > 0) {
          setHotPackage(safeBasename, Buffer.concat(chunks, totalMem), Date.now());
        }
        fs.promises
          .rename(tmpPath, resolvedPath)
          .catch(() => {})
          .finally(() => finishOnce());
      });
      gridStream.pipe(diskOut);
    } catch {
      finishOnce();
    }
  }).finally(() => {
    pendingGridFsWarms.delete(safeBasename);
  });

  pendingGridFsWarms.set(safeBasename, task);
  return task;
}

async function warmModPackageIntoRam(safeBasename: string): Promise<void> {
  if (!safeBasename || getHotPackage(safeBasename)) return;
  const resolvedPath = path.resolve(UPLOADS_DIR, path.basename(safeBasename));
  if (!resolvedPath.startsWith(UPLOADS_DIR + path.sep)) return;

  try {
    const stat = await fs.promises.stat(resolvedPath);
    if (stat.isFile() && stat.size <= HOT_PACKAGE_MAX_FILE_BYTES) {
      const buf = await fs.promises.readFile(resolvedPath);
      setHotPackage(safeBasename, buf, stat.mtimeMs);
    }
    return;
  } catch {
    // Not on local disk yet; restore from MONGODB_URL GridFS if available
  }

  await warmGridFsToDiskBackground(safeBasename, resolvedPath);
}

async function warmAllPackagesIntoRam(): Promise<void> {
  let remainingBudget = HOT_PACKAGE_MAX_TOTAL_BYTES;
  for (const mod of db.mods.slice(0, 12)) {
    for (const pkg of [mod.zipFile, mod.extraZipFile]) {
      if (!pkg?.storedName) continue;
      const size = pkg.sizeBytes || 0;
      if (size > 0 && size <= HOT_PACKAGE_MAX_FILE_BYTES && remainingBudget - size >= 0) {
        remainingBudget -= size;
        await warmModPackageIntoRam(pkg.storedName).catch(() => {});
      }
    }
  }
}

const activeGridFsTeeWrites = new Set<string>();

function syncZipToGridFsBackground(storedBasename: string, storedPath: string) {
  if (!mongoGridFs || dbBackend !== 'mongodb') return;
  if (pendingGridFsUploads.has(storedBasename)) return;

  const ext = getPackageExtension(storedBasename);
  const contentType = getPackageMimeType(ext);

  const task = (async () => {
    try {
      const existing = await mongoGridFs!.find({ filename: storedBasename }).toArray();
      if (existing.length > 0) {
        await Promise.all(existing.map((f) => mongoGridFs!.delete(f._id).catch(() => {})));
      }
      await new Promise<void>((resolve) => {
        const uploadStream = mongoGridFs!.openUploadStream(storedBasename, {
          metadata: { contentType },
        });
        uploadStream.on('finish', () => resolve());
        uploadStream.on('error', (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`Background GridFS sync error for ${storedBasename}:`, msg);
          if (/quota/i.test(msg)) {
            void pruneOrphanedGridFsPackages();
          }
          resolve();
        });
        fs.createReadStream(storedPath)
          .on('error', () => resolve())
          .pipe(uploadStream);
      });
    } catch (err) {
      console.warn(`GridFS sync error for ${storedBasename}:`, err);
    }
  })().finally(() => {
    pendingGridFsUploads.delete(storedBasename);
  });
  pendingGridFsUploads.set(storedBasename, task);
}

async function ensureUploadsBackedUpToGridFs(): Promise<void> {
  if (!mongoGridFs || dbBackend !== 'mongodb') return;
  for (const mod of db.mods) {
    for (const pkg of [mod.zipFile, mod.extraZipFile]) {
      const storedName = pkg?.storedName;
      if (!storedName || storedName.startsWith('local-idb:')) continue;
      const safeBasename = path.basename(storedName);
      const localPath = path.resolve(UPLOADS_DIR, safeBasename);
      if (!localPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(localPath)) continue;
      try {
        const found = await mongoGridFs.find({ filename: safeBasename }).limit(1).toArray();
        if (found.length === 0) {
          syncZipToGridFsBackground(safeBasename, localPath);
        }
      } catch {
        // ignore transient check failure
      }
    }
  }
}

interface ChunkUploadSession {
  uploadId: string;
  storedBasename: string;
  partPath: string;
  finalPath: string;
  originalName: string;
  sizeBytes: number;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: Set<number>;
  fileHandle?: fs.promises.FileHandle;
  sha256?: string;
  createdAt: number;
  updatedAt: number;
}

const chunkUploadSessions = new Map<string, ChunkUploadSession>();
const CHUNK_SESSION_TTL_MS = 30 * 60 * 1000;

function cleanupStaleChunkSessions() {
  const cutoff = Date.now() - CHUNK_SESSION_TTL_MS;
  for (const [id, session] of chunkUploadSessions.entries()) {
    if (session.updatedAt < cutoff) {
      chunkUploadSessions.delete(id);
      if (session.fileHandle) {
        void session.fileHandle.close().catch(() => {});
        session.fileHandle = undefined;
      }
      if (fs.existsSync(session.partPath)) {
        try {
          fs.unlinkSync(session.partPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }
}

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const safeName = sanitizeZipFilename(file.originalname);
    const unique = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName}`;
    cb(null, unique);
  },
});

const uploadZipMiddleware = multer({
  storage: uploadStorage,
  limits: {
    fileSize: MAX_ZIP_UPLOAD_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const lower = normalizePackageFilename(file.originalname).toLowerCase();
    const isZip = lower.endsWith('.zip');
    const isApk = lower.endsWith('.apk');
    const isLua = lower.endsWith('.lua');
    if (!isZip && !isApk && !isLua) {
      cb(new Error('Only .zip, .apk, and .lua files are allowed.'));
      return;
    }
    cb(null, true);
  },
});

const uploadVideoMiddleware = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 100 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const lower = file.originalname.toLowerCase();
    if (!lower.endsWith('.mp4') && !lower.endsWith('.webm') && !lower.endsWith('.mov')) {
      cb(new Error('Only video files (.mp4, .webm, .mov) are allowed.'));
      return;
    }
    cb(null, true);
  },
});

function inspectZipFileOnDisk(
  filePath: string,
  fileSize: number
): { validMagic: boolean; validArchive: boolean; entryCount: number; entriesPreview: string[] } {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = new Uint8Array(4);
    const headerRead = fs.readSync(fd, header, 0, 4, 0);
    if (headerRead < 4 || !isZipMagicBytes(header)) {
      return { validMagic: false, validArchive: false, entryCount: 0, entriesPreview: [] };
    }

    const tailSize = Math.min(fileSize, 70 * 1024);
    const tailStart = Math.max(0, fileSize - tailSize);
    const tailBuf = new Uint8Array(tailSize);
    fs.readSync(fd, tailBuf, 0, tailSize, tailStart);

    const eocd = findZipEocd(tailBuf);
    if (!eocd) {
      return { validMagic: true, validArchive: false, entryCount: 0, entriesPreview: [] };
    }

    // Handle Zip64 sentinel or standard EOCD offsets without reading entire 1GB file
    if (eocd.cdOffset === 0xffffffff || eocd.totalEntries === 0xffff) {
      return { validMagic: true, validArchive: true, entryCount: eocd.totalEntries, entriesPreview: [] };
    }

    if (eocd.cdOffset + eocd.cdSize > fileSize) {
      return { validMagic: true, validArchive: false, entryCount: 0, entriesPreview: [] };
    }

    const cdReadLen = Math.min(eocd.cdSize, 2 * 1024 * 1024);
    const cdBuf = new Uint8Array(cdReadLen);
    fs.readSync(fd, cdBuf, 0, cdReadLen, eocd.cdOffset);
    const entriesPreview = parseCentralDirectoryEntries(cdBuf, eocd.totalEntries, 8);

    return {
      validMagic: true,
      validArchive: true,
      entryCount: eocd.totalEntries,
      entriesPreview,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function collectRenderProjectEntries(): ZipBuildEntry[] {
  const entries: ZipBuildEntry[] = [];
  const rootFiles = [
    'package.json',
    'package-lock.json',
    'render.yaml',
    '.npmrc',
    '.node-version',
    '.env.example',
    '.gitignore',
    'index.html',
    'tsconfig.json',
    'vite.config.ts',
    'server.ts',
    'metadata.json',
  ];

  for (const rel of rootFiles) {
    const abs = path.resolve(ROOT_DIR, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      entries.push({
        name: rel,
        data: new Uint8Array(fs.readFileSync(abs)),
      });
    }
  }

  function walkDir(dirAbs: string, relPrefix: string, skipDirs: Set<string>) {
    if (!fs.existsSync(dirAbs)) return;
    const items = fs.readdirSync(dirAbs, { withFileTypes: true });
    for (const item of items) {
      const relPath = `${relPrefix}/${item.name}`;
      if (skipDirs.has(relPath) || item.name.startsWith('.DS_Store')) continue;
      const absPath = path.resolve(dirAbs, item.name);
      if (item.isDirectory()) {
        walkDir(absPath, relPath, skipDirs);
      } else if (item.isFile()) {
        entries.push({
          name: relPath,
          data: new Uint8Array(fs.readFileSync(absPath)),
        });
      }
    }
  }

  walkDir(path.resolve(ROOT_DIR, 'src'), 'src', new Set());
  walkDir(path.resolve(ROOT_DIR, 'public'), 'public', new Set(['public/assets/aistudio']));

  return entries;
}

async function startServer() {
  // Connect MONGODB_URL with a bounded startup wait so port binding is never blocked by slow DNS/network
  await Promise.race([
    initMongoDbIfConfigured().catch(() => false),
    new Promise<void>((resolve) => setTimeout(resolve, 4000)),
  ]);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '15mb' }));

  // ==========================================
  // Health Check (Render / MONGODB_URL)
  // ==========================================
  app.get('/api/health', (_req, res) => {
    const dbConfigured = Boolean(resolveMongoDbUri());
    res.json({
      ok: true,
      service: 'lmod-free',
      db: dbBackend,
      dbConfigured,
      persistentStorage: dbBackend === 'mongodb',
      lastDbError,
      lastDbSyncAt,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  // ==========================================
  // Dual-Role Auth & First-Run Setup Routes
  // ==========================================
  function getAuthStatus(role: AuthRole) {
    const envCfg = getEnvCredentials(role);
    const creds = loadCredentialsFile();
    const record = role === 'owner' ? creds.owner : creds.admin;
    return {
      role,
      needsSetup: !envCfg.configured && !record,
      envConfigured: envCfg.configured,
      adminPanelEnabled: db.settings.adminPanelEnabled,
    };
  }

  app.get('/api/admin/status', (_req, res) => {
    res.json(getAuthStatus('admin'));
  });

  app.get('/api/auth/status', (req, res) => {
    const role: AuthRole = req.query.role === 'owner' ? 'owner' : 'admin';
    res.json(getAuthStatus(role));
  });

  function handleBootstrap(role: AuthRole, req: Request, res: Response) {
    const envCfg = getEnvCredentials(role);
    const creds = loadCredentialsFile();
    const existing = role === 'owner' ? creds.owner : creds.admin;

    if (envCfg.configured || existing) {
      res.status(409).json({
        error: `${role === 'owner' ? 'Owner' : 'Admin'} credentials are already configured.`,
      });
      return;
    }

    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const record: CredentialRecord = {
      email,
      salt,
      passwordHash: hashPassword(password, salt),
      createdAt: Date.now(),
    };

    if (role === 'owner') creds.owner = record;
    else creds.admin = record;
    saveCredentialsFile(creds);

    const token = signSessionToken(email, role);
    pushLog('login', `${role === 'owner' ? 'Owner' : 'Admin'} account claimed (${email})`);
    saveDb();

    res.json({ ok: true, token, role, email });
  }

  app.post('/api/admin/bootstrap', (req, res) => handleBootstrap('admin', req, res));

  app.post('/api/auth/bootstrap', (req, res) => {
    const role: AuthRole = req.body?.role === 'owner' ? 'owner' : 'admin';
    handleBootstrap(role, req, res);
  });

  app.post('/api/login', (req, res) => {
    const requestedRole: AuthRole = req.body?.type === 'owner' ? 'owner' : 'admin';
    if (requestedRole === 'admin' && !db.settings.adminPanelEnabled) {
      res.status(403).json({ error: 'Admin panel has been disabled by Owner.' });
      return;
    }

    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const envCfg = getEnvCredentials(requestedRole);
    let valid = false;

    if (envCfg.configured) {
      valid =
        safeEqualString(email, envCfg.email) && safeEqualString(password, envCfg.password);
    } else {
      const creds = loadCredentialsFile();
      const record = requestedRole === 'owner' ? creds.owner : creds.admin;
      if (!record) {
        res.status(400).json({
          error: `${requestedRole === 'owner' ? 'Owner' : 'Admin'} account not yet claimed. Complete setup first.`,
        });
        return;
      }
      const attemptHash = hashPassword(password, record.salt);
      valid =
        safeEqualString(email, record.email) && safeEqualString(attemptHash, record.passwordHash);
    }

    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = signSessionToken(email, requestedRole);
    pushLog('login', `${requestedRole === 'owner' ? 'Owner' : 'Admin'} signed in (${email})`);
    saveDb();

    res.json({ ok: true, token, role: requestedRole, email });
  });

  app.get('/api/verify', (req, res) => {
    const token = getBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const session = verifySessionToken(token);
    if (!session) {
      res.status(401).json({ error: 'Session expired.' });
      return;
    }

    const requestedRole = req.query.role === 'owner' ? 'owner' : 'admin';
    if (requestedRole === 'owner' && session.role !== 'owner') {
      res.status(403).json({ error: 'Owner role required.' });
      return;
    }
    if (!db.settings.adminPanelEnabled && session.role !== 'owner') {
      res.status(403).json({ error: 'Admin panel has been disabled by Owner.' });
      return;
    }

    res.json({
      ok: true,
      role: session.role,
      email: session.email,
      elevated: session.role === 'owner' && requestedRole === 'admin',
    });
  });

  app.post('/api/logout', (req, res) => {
    const token = getBearerToken(req);
    if (token) {
      const session = verifySessionToken(token);
      if (session?.jti) revokedTokens.add(session.jti);
    }
    res.json({ ok: true });
  });

  // ==========================================
  // Public Storefront & Settings Routes
  // ==========================================
  app.get('/api/settings', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json(db.settings);
  });

  app.post('/api/settings', requireAdmin, (req, res) => {
    const session = (req as Request & { authSession?: SessionPayload }).authSession;
    const body = req.body || {};

    if (Array.isArray(body.categories)) {
      db.settings.categories = (body.categories as Array<{ id?: unknown; name?: unknown; icon?: unknown }>)
        .filter((c): c is { id: string; name: string; icon?: string } => {
          return (
            Boolean(c) &&
            typeof c.id === 'string' &&
            typeof c.name === 'string'
          );
        })
        .map((c) => ({
          id: c.id.slice(0, 64),
          name: c.name.trim().slice(0, 60),
          icon: typeof c.icon === 'string' ? c.icon.slice(0, 40) : 'fa-tag',
        }));
    }
    if (typeof body.announcement === 'string') {
      db.settings.announcement = body.announcement.slice(0, 300);
    }
    if (typeof body.downloadsEnabled === 'boolean') {
      db.settings.downloadsEnabled = body.downloadsEnabled;
    }
    if (typeof body.maintenance === 'boolean') {
      db.settings.maintenance = body.maintenance;
    }

    // Owner-only site controls & branding fields
    if (session?.role === 'owner') {
      if (typeof body.adminPanelEnabled === 'boolean') {
        db.settings.adminPanelEnabled = body.adminPanelEnabled;
      }
      if (typeof body.registrationOpen === 'boolean') {
        db.settings.registrationOpen = body.registrationOpen;
      }
      if (typeof body.logoText === 'string') {
        db.settings.logoText = body.logoText.trim().slice(0, 40) || 'LMOD-FREE';
      }
      if (typeof body.heroTitle === 'string') {
        db.settings.heroTitle = body.heroTitle.trim().slice(0, 140);
      }
      if (typeof body.heroSubtitle === 'string') {
        db.settings.heroSubtitle = body.heroSubtitle.trim().slice(0, 320);
      }
      if (typeof body.safePromise === 'string') {
        db.settings.safePromise = body.safePromise.trim().slice(0, 1000);
      }
      if (typeof body.safeRules === 'string') {
        db.settings.safeRules = body.safeRules.trim().slice(0, 1500);
      }
      if (typeof body.loaderTitle === 'string') {
        db.settings.loaderTitle = body.loaderTitle.trim().slice(0, 120);
      }
      if (typeof body.loaderSubtitle === 'string') {
        db.settings.loaderSubtitle = body.loaderSubtitle.trim().slice(0, 200);
      }
      if (typeof body.loaderImage === 'string') {
        if (body.loaderImage === '' || isSafeImageOrUrl(body.loaderImage, true)) {
          db.settings.loaderImage = body.loaderImage;
        }
      }
      if (Array.isArray(body.communityLinks)) {
        const sanitizedLinks: CommunityLink[] = [];
        for (const rawLink of body.communityLinks) {
          if (!rawLink || typeof rawLink.name !== 'string' || typeof rawLink.url !== 'string') {
            continue;
          }
          if (!isSafeHttpUrl(rawLink.url)) continue;
          const img =
            typeof rawLink.image === 'string' && isSafeImageOrUrl(rawLink.image, true)
              ? rawLink.image
              : '';
          sanitizedLinks.push({
            id: typeof rawLink.id === 'string' ? rawLink.id : crypto.randomUUID(),
            name: rawLink.name.trim().slice(0, 60),
            url: rawLink.url.trim(),
            icon: typeof rawLink.icon === 'string' ? rawLink.icon.trim().slice(0, 40) : 'fa-link',
            color:
              typeof rawLink.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(rawLink.color)
                ? rawLink.color
                : '#8b5cf6',
            image: img,
          });
        }
        db.settings.communityLinks = sanitizedLinks;
      }
    }

    saveDb();
    res.json({ ok: true, settings: db.settings });
  });

  app.get('/api/mods', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json(db.mods);
  });

  // ==========================================
  // .zip Upload (Fast Raw, Parallel Chunked & Multipart) & Streaming Download
  // ==========================================
  function isAllowedPackageFile(name: string): boolean {
    const lower = normalizePackageFilename(name).toLowerCase();
    return lower.endsWith('.zip') || lower.endsWith('.apk') || lower.endsWith('.lua');
  }

  function finalizeZipFileOnDisk(
    storedBasename: string,
    storedPath: string,
    safeOriginalName: string,
    sizeBytes: number,
    sha256?: string
  ): { ok: true; zipFile: ZipPackageMeta } | { ok: false; status: number; error: string } {
    const ext = getPackageExtension(safeOriginalName);
    let entryCount = 1;
    let entriesPreview: string[] = [safeOriginalName];

    if (ext === '.lua') {
      if (!fs.existsSync(storedPath) || sizeBytes < 1) {
        if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
        return { ok: false, status: 400, error: 'Uploaded .lua script is empty.' };
      }
      try {
        const sample = fs.readFileSync(storedPath, 'utf8').slice(0, 64 * 1024);
        const lines = sample.split(/\r?\n/).filter((l) => l.trim().length > 0);
        entryCount = Math.max(1, lines.length);
        entriesPreview = [safeOriginalName, `${entryCount} script lines`];
      } catch {
        entryCount = 1;
        entriesPreview = [safeOriginalName];
      }
    } else if (ext === '.apk') {
      const inspection = inspectZipFileOnDisk(storedPath, sizeBytes);
      if (!inspection.validMagic) {
        if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
        return {
          ok: false,
          status: 400,
          error: `Invalid file signature. File must be a genuine ${ext} package.`,
        };
      }
      entryCount = inspection.entryCount > 0 ? inspection.entryCount : 1;
      entriesPreview =
        inspection.entriesPreview.length > 0
          ? inspection.entriesPreview
          : ['AndroidManifest.xml', 'classes.dex'];
    } else {
      const inspection = inspectZipFileOnDisk(storedPath, sizeBytes);
      if (!inspection.validMagic) {
        if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
        return {
          ok: false,
          status: 400,
          error: 'Invalid file signature. File must be a genuine .zip archive.',
        };
      }

      if (!inspection.validArchive) {
        if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
        return { ok: false, status: 400, error: 'Corrupted or incomplete .zip archive.' };
      }
      entryCount = inspection.entryCount;
      entriesPreview = inspection.entriesPreview;
    }

    syncZipToGridFsBackground(storedBasename, storedPath);

    const cleanSha =
      typeof sha256 === 'string' && /^[a-f0-9]{64}$/i.test(sha256.trim())
        ? sha256.trim().toLowerCase()
        : undefined;

    const meta: ZipPackageMeta = {
      storedName: storedBasename,
      originalName: safeOriginalName,
      sizeBytes,
      sizeFormatted: formatFileSize(sizeBytes),
      entryCount,
      entriesPreview,
      uploadedAt: Date.now(),
      ...(cleanSha ? { sha256: cleanSha } : {}),
    };

    pushLog('upload', `Uploaded ${ext} package: ${safeOriginalName} (${meta.sizeFormatted})`);
    saveDb();
    return { ok: true, zipFile: meta };
  }

  // Fast 1-shot raw binary upload (<= 16 MB) — zero multipart boundary overhead & 0ms pre-hash
  app.post(
    '/api/upload-zip/raw',
    requireAdmin,
    express.raw({ type: 'application/octet-stream', limit: '20mb' }),
    async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({ error: 'Raw binary package body is required.' });
        return;
      }

      const rawHeaderName =
        typeof req.headers['x-file-name'] === 'string' ? req.headers['x-file-name'] : 'package.zip';
      let decodedName = 'package.zip';
      try {
        decodedName = decodeURIComponent(rawHeaderName);
      } catch {
        decodedName = rawHeaderName;
      }

      if (!isAllowedPackageFile(decodedName)) {
        res.status(400).json({ error: 'Only .zip, .apk, and .lua files are allowed.' });
        return;
      }

      const ext = getPackageExtension(decodedName);
      const minBytes = ext === '.lua' ? 1 : 22;
      const sizeBytes = req.body.length;
      if (sizeBytes < minBytes || sizeBytes > 16 * 1024 * 1024) {
        res.status(400).json({ error: `Invalid ${ext} size for fast single-shot upload.` });
        return;
      }

      if (ext !== '.lua' && !isZipMagicBytes(req.body.subarray(0, 4))) {
        res
          .status(400)
          .json({ error: `Invalid file signature. File must be a genuine ${ext} package.` });
        return;
      }

      const safeOriginalName = sanitizeZipFilename(decodedName);
      const storedBasename = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeOriginalName}`;
      const storedPath = path.resolve(UPLOADS_DIR, storedBasename);
      if (!storedPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid upload path.' });
        return;
      }

      try {
        await fs.promises.writeFile(storedPath, req.body);
        const headerSha =
          typeof req.headers['x-file-sha256'] === 'string' ? req.headers['x-file-sha256'] : '';
        const resolvedSha =
          headerSha ||
          crypto
            .createHash('sha256')
            .update(req.body.subarray(0, 4 * 1024 * 1024))
            .digest('hex');

        const result = finalizeZipFileOnDisk(
          storedBasename,
          storedPath,
          safeOriginalName,
          sizeBytes,
          resolvedSha
        );
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        setHotPackage(storedBasename, Buffer.from(req.body), Date.now());
        res.json({ ok: true, zipFile: result.zipFile });
      } catch {
        if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
        res.status(500).json({ error: `Failed to save uploaded ${ext} file.` });
      }
    }
  );

  // Parallel chunked upload: Step 1 — Initialize upload session with persistent file handle
  app.post('/api/upload-zip/init', requireAdmin, async (req, res) => {
    cleanupStaleChunkSessions();
    const rawName = typeof req.body?.filename === 'string' ? req.body.filename : '';
    const sizeBytes = Number(req.body?.sizeBytes);
    const requestedChunk = Number(req.body?.chunkSize);
    const sha256 = typeof req.body?.sha256 === 'string' ? req.body.sha256 : undefined;

    if (!rawName || !isAllowedPackageFile(rawName)) {
      res.status(400).json({ error: 'Only .zip, .apk, and .lua files are allowed.' });
      return;
    }
    const ext = getPackageExtension(rawName);
    const minBytes = ext === '.lua' ? 1 : 22;
    if (!Number.isFinite(sizeBytes) || sizeBytes < minBytes || sizeBytes > MAX_ZIP_UPLOAD_BYTES) {
      res.status(400).json({ error: `File size must be between ${minBytes} B and 1 GB.` });
      return;
    }

    const chunkSize = Number.isFinite(requestedChunk)
      ? Math.max(512 * 1024, Math.min(Math.floor(requestedChunk), 16 * 1024 * 1024))
      : 8 * 1024 * 1024;
    const totalChunks = Math.ceil(sizeBytes / chunkSize);

    const safeOriginalName = sanitizeZipFilename(rawName);
    const uploadId = crypto.randomUUID();
    const storedBasename = `${Date.now()}-${uploadId.slice(0, 8)}-${safeOriginalName}`;
    const partPath = path.resolve(UPLOADS_DIR, `${uploadId}.part`);
    const finalPath = path.resolve(UPLOADS_DIR, storedBasename);

    if (
      !partPath.startsWith(UPLOADS_DIR + path.sep) ||
      !finalPath.startsWith(UPLOADS_DIR + path.sep)
    ) {
      res.status(400).json({ error: 'Invalid upload path.' });
      return;
    }

    try {
      const fh = await fs.promises.open(partPath, 'w+');

      chunkUploadSessions.set(uploadId, {
        uploadId,
        storedBasename,
        partPath,
        finalPath,
        originalName: safeOriginalName,
        sizeBytes,
        chunkSize,
        totalChunks,
        receivedChunks: new Set<number>(),
        fileHandle: fh,
        sha256,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      res.json({ ok: true, uploadId, chunkSize, totalChunks });
    } catch {
      res.status(500).json({ error: 'Failed to initialize package upload session.' });
    }
  });

  // Parallel chunked upload: Step 2 — Write raw binary chunk directly via open pwrite handle
  app.post(
    '/api/upload-zip/chunk/:uploadId/:index',
    requireAdmin,
    express.raw({ type: 'application/octet-stream', limit: '20mb' }),
    async (req, res) => {
      const uploadId = String(req.params.uploadId || '');
      const index = Number(req.params.index);
      const session = chunkUploadSessions.get(uploadId);

      if (!session) {
        res.status(404).json({ error: 'Upload session not found or expired.' });
        return;
      }
      if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks) {
        res.status(400).json({ error: 'Invalid chunk index.' });
        return;
      }
      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({ error: 'Binary chunk payload required.' });
        return;
      }

      const expectedOffset = index * session.chunkSize;
      const expectedLen = Math.min(session.chunkSize, session.sizeBytes - expectedOffset);
      if (req.body.length !== expectedLen) {
        res.status(400).json({
          error: `Chunk ${index} size mismatch (expected ${expectedLen}, got ${req.body.length}).`,
        });
        return;
      }

      const chunkExt = getPackageExtension(session.originalName);
      if (index === 0 && chunkExt !== '.lua' && !isZipMagicBytes(req.body.subarray(0, 4))) {
        chunkUploadSessions.delete(uploadId);
        if (session.fileHandle) {
          await session.fileHandle.close().catch(() => {});
          session.fileHandle = undefined;
        }
        if (fs.existsSync(session.partPath)) fs.unlinkSync(session.partPath);
        res
          .status(400)
          .json({ error: `Invalid file signature. File must be a genuine ${chunkExt} package.` });
        return;
      }

      try {
        if (session.fileHandle) {
          await session.fileHandle.write(req.body, 0, req.body.length, expectedOffset);
        } else {
          const fh = await fs.promises.open(session.partPath, 'r+');
          try {
            await fh.write(req.body, 0, req.body.length, expectedOffset);
          } finally {
            await fh.close();
          }
        }
        session.receivedChunks.add(index);
        session.updatedAt = Date.now();
        res.json({
          ok: true,
          index,
          received: session.receivedChunks.size,
          totalChunks: session.totalChunks,
        });
      } catch {
        res.status(500).json({ error: `Failed to write chunk ${index}.` });
      }
    }
  );

  // Parallel chunked upload: Step 3 — Verify & finalize immediately
  app.post('/api/upload-zip/complete/:uploadId', requireAdmin, async (req, res) => {
    const uploadId = String(req.params.uploadId || '');
    const session = chunkUploadSessions.get(uploadId);
    if (!session) {
      res.status(404).json({ error: 'Upload session not found or expired.' });
      return;
    }

    if (session.receivedChunks.size !== session.totalChunks) {
      res.status(400).json({
        error: `Upload incomplete (${session.receivedChunks.size}/${session.totalChunks} chunks received).`,
      });
      return;
    }

    chunkUploadSessions.delete(uploadId);

    try {
      if (session.fileHandle) {
        await session.fileHandle.close().catch(() => {});
        session.fileHandle = undefined;
      }

      const stat = await fs.promises.stat(session.partPath);
      if (stat.size !== session.sizeBytes) {
        await fs.promises.unlink(session.partPath).catch(() => {});
        res.status(400).json({ error: 'Assembled package file size mismatch.' });
        return;
      }

      await fs.promises.rename(session.partPath, session.finalPath);

      const shaFromBody =
        typeof req.body?.sha256 === 'string' ? req.body.sha256 : session.sha256;
      const result = finalizeZipFileOnDisk(
        session.storedBasename,
        session.finalPath,
        session.originalName,
        session.sizeBytes,
        shaFromBody
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ ok: true, zipFile: result.zipFile });
    } catch {
      if (fs.existsSync(session.partPath)) fs.unlinkSync(session.partPath);
      if (fs.existsSync(session.finalPath)) fs.unlinkSync(session.finalPath);
      res.status(500).json({ error: 'Failed to finalize uploaded package archive.' });
    }
  });

  app.delete('/api/upload-zip/abort/:uploadId', requireAdmin, (req, res) => {
    const uploadId = String(req.params.uploadId || '');
    const session = chunkUploadSessions.get(uploadId);
    if (session) {
      chunkUploadSessions.delete(uploadId);
      if (session.fileHandle) {
        void session.fileHandle.close().catch(() => {});
        session.fileHandle = undefined;
      }
      if (fs.existsSync(session.partPath)) {
        try {
          fs.unlinkSync(session.partPath);
        } catch {
          // ignore
        }
      }
    }
    res.json({ ok: true });
  });

  app.post('/api/upload-video', requireAdmin, uploadVideoMiddleware.single('videoFile'), (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'No video file provided.' });
      return;
    }
    const videoUrl = `/uploads/${file.filename}`;
    res.json({ ok: true, videoUrl });
  });

  // Backward-compatible multipart .zip upload
  app.post('/api/upload-zip', requireAdmin, (req, res) => {
    uploadZipMiddleware.single('zipFile')(req, res, (err: unknown) => {
      if (err) {
        const msg = err instanceof Error ? err.message : 'Failed to upload .zip file.';
        res.status(400).json({ error: msg });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No .zip file provided.' });
        return;
      }

      const storedBasename = path.basename(file.filename);
      const storedPath = path.resolve(UPLOADS_DIR, storedBasename);
      if (!storedPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid upload path.' });
        return;
      }

      try {
        const safeOriginalName = sanitizeZipFilename(file.originalname);
        const result = finalizeZipFileOnDisk(
          storedBasename,
          storedPath,
          safeOriginalName,
          file.size
        );
        if (!result.ok) {
          res.status(result.status).json({ error: result.error });
          return;
        }
        res.json({ ok: true, zipFile: result.zipFile });
      } catch {
        if (fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
        res.status(500).json({ error: 'Failed to process uploaded .zip archive.' });
      }
    });
  });

  async function findOrLoadModIndex(modId: number): Promise<number> {
    if (!Number.isFinite(modId) || modId <= 0) return -1;
    const localIdx = db.mods.findIndex((m) => Number(m.id) === modId);
    if (localIdx !== -1) return localIdx;
    if (dbBackend === 'mongodb' && mongoModsColl) {
      try {
        const remoteDoc = await mongoModsColl.findOne({ _id: String(modId) });
        if (remoteDoc?.data) {
          db.mods.unshift(remoteDoc.data);
          return 0;
        }
      } catch {
        // ignore transient DB read errors
      }
    }
    return -1;
  }

  app.post('/api/mods/:id/warm', async (req, res) => {
    const modId = Number(req.params.id);
    const idx = await findOrLoadModIndex(modId);
    const mod = idx !== -1 ? db.mods[idx] : undefined;
    if (mod?.zipFile?.storedName) {
      void warmModPackageIntoRam(mod.zipFile.storedName).catch(() => {});
    }
    if (mod?.extraZipFile?.storedName) {
      void warmModPackageIntoRam(mod.extraZipFile.storedName).catch(() => {});
    }
    res.json({ ok: true });
  });

  app.get('/api/mods/:id/download', async (req, res) => {
    if (!db.settings.downloadsEnabled) {
      res.status(403).json({ error: 'Downloads are temporarily disabled by Owner.' });
      return;
    }

    const modId = Number(req.params.id);
    const modIdx = await findOrLoadModIndex(modId);
    const mod = modIdx !== -1 ? db.mods[modIdx] : undefined;
    if (!mod) {
      res.status(404).json({ error: 'Mod not found.' });
      return;
    }
    if (mod.disableDownload) {
      res.status(403).json({ error: `Download for "${mod.title}" has been disabled.` });
      return;
    }

    const rawFormat = typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : '';
    const requestedExt = rawFormat
      ? rawFormat.startsWith('.')
        ? rawFormat
        : `.${rawFormat}`
      : '';
    const rawSlot = typeof req.query.slot === 'string' ? req.query.slot.trim().toLowerCase() : '';

    const attachedPackages = [mod.zipFile, mod.extraZipFile].filter((p): p is ZipPackageMeta =>
      Boolean(p && p.storedName)
    );
    let targetPackage: ZipPackageMeta | null = null;
    if (requestedExt) {
      targetPackage =
        attachedPackages.find((p) => getPackageExtension(p.originalName) === requestedExt) || null;
      if (!targetPackage) {
        res.status(404).json({ error: `No ${requestedExt} package is attached to this mod.` });
        return;
      }
    } else if (rawSlot === 'extra' && mod.extraZipFile?.storedName) {
      targetPackage = mod.extraZipFile;
    } else {
      targetPackage = mod.zipFile?.storedName
        ? mod.zipFile
        : mod.extraZipFile?.storedName
        ? mod.extraZipFile
        : null;
    }

    if (targetPackage && targetPackage.storedName) {
      const safeBasename = path.basename(targetPackage.storedName);
      const resolvedPath = path.resolve(UPLOADS_DIR, safeBasename);
      const downloadFilename = sanitizeZipFilename(targetPackage.originalName || `${mod.title}.zip`);
      const ext = getPackageExtension(downloadFilename);
      const mimeType = getPackageMimeType(ext);

      req.socket?.setNoDelay(true);

      const applyDownloadHeaders = (totalLen: number, lastModifiedStr?: string) => {
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.setHeader('X-Accel-Buffering', 'no');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${downloadFilename}"; filename*=UTF-8''${encodeURIComponent(downloadFilename)}`
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('ETag', `"${safeBasename}-${totalLen}"`);
        if (lastModifiedStr) {
          res.setHeader('Last-Modified', lastModifiedStr);
        }
      };

      const isHeadRequest = req.method === 'HEAD';

      const parseValidRange = (totalLen: number, etagValue: string): { start: number; end: number } | null => {
        if (totalLen <= 0) return null;
        const ifRange = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'].trim() : '';
        if (ifRange && ifRange !== etagValue) {
          return null;
        }
        const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
        const rangeMatch = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
        if (!rangeMatch) return null;
        const start = Math.min(totalLen - 1, Number(rangeMatch[1]));
        const end = rangeMatch[2] ? Math.min(totalLen - 1, Number(rangeMatch[2])) : totalLen - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return null;
        return { start, end };
      };

      const sendHotEntryFast = (entry: HotPackageEntry) => {
        const totalLen = entry.size;
        const etagValue = `"${safeBasename}-${totalLen}"`;
        applyDownloadHeaders(totalLen, entry.lastModified);
        const range = parseValidRange(totalLen, etagValue);

        if (range) {
          const slice = entry.buf.subarray(range.start, range.end + 1);
          res.status(206);
          res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${totalLen}`);
          res.setHeader('Content-Length', String(slice.byteLength));
          res.flushHeaders();
          if (isHeadRequest) {
            res.end();
            return;
          }
          res.end(slice);
          return;
        }

        res.setHeader('Content-Length', String(totalLen));
        res.flushHeaders();
        if (isHeadRequest) {
          res.end();
          return;
        }
        res.end(entry.buf);
      };

      const hotEntry = getHotPackage(safeBasename);
      if (hotEntry) {
        sendHotEntryFast(hotEntry);
        return;
      }

      if (resolvedPath.startsWith(UPLOADS_DIR + path.sep)) {
        try {
          const stat = await fs.promises.stat(resolvedPath);
          if (stat.isFile()) {
            const totalLen = stat.size;
            const lastMod = stat.mtime.toUTCString();
            const etagValue = `"${safeBasename}-${totalLen}"`;

            if (!isHeadRequest && totalLen <= HOT_PACKAGE_MAX_FILE_BYTES) {
              const buf = await fs.promises.readFile(resolvedPath);
              setHotPackage(safeBasename, buf, stat.mtimeMs);
              const freshEntry = getHotPackage(safeBasename);
              if (freshEntry) {
                sendHotEntryFast(freshEntry);
                return;
              }
            }

            applyDownloadHeaders(totalLen, lastMod);
            const range = parseValidRange(totalLen, etagValue);

            if (range) {
              res.status(206);
              res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${totalLen}`);
              res.setHeader('Content-Length', String(range.end - range.start + 1));
              res.flushHeaders();
              if (isHeadRequest) {
                res.end();
                return;
              }
              const stream = fs.createReadStream(resolvedPath, {
                start: range.start,
                end: range.end,
                highWaterMark: 2 * 1024 * 1024,
              });
              stream.on('error', () => {
                if (!res.headersSent) res.status(500).end();
                else res.destroy();
              });
              res.on('close', () => stream.destroy());
              stream.pipe(res);
              return;
            }

            res.setHeader('Content-Length', String(totalLen));
            res.flushHeaders();
            if (isHeadRequest) {
              res.end();
              return;
            }
            const fullStream = fs.createReadStream(resolvedPath, {
              highWaterMark: 2 * 1024 * 1024,
            });
            fullStream.on('error', () => {
              if (!res.headersSent) res.status(500).end();
              else res.destroy();
            });
            res.on('close', () => fullStream.destroy());
            fullStream.pipe(res);
            return;
          }
        } catch {
          // file not present on local disk yet; fall through to GridFS restore
        }
      }

      const pendingSync = pendingGridFsUploads.get(safeBasename);
      if (pendingSync) {
        await pendingSync;
      }

      if (mongoGridFs && dbBackend === 'mongodb') {
        let files: Array<{ length?: number; uploadDate?: Date }> = [];
        try {
          files = await mongoGridFs.find({ filename: safeBasename }).limit(1).toArray();
        } catch {
          res.status(503).json({
            error: 'Cloud package storage is reconnecting. Please try again in a few seconds.',
          });
          return;
        }

        if (files.length > 0) {
          const totalLen = typeof files[0].length === 'number' ? files[0].length : 0;
          const etagValue = `"${safeBasename}-${totalLen}"`;
          const lastMod =
            files[0].uploadDate instanceof Date ? files[0].uploadDate.toUTCString() : undefined;
          applyDownloadHeaders(totalLen, lastMod);

          const range = parseValidRange(totalLen, etagValue);

          if (range) {
            void warmGridFsToDiskBackground(safeBasename, resolvedPath);
            res.status(206);
            res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${totalLen}`);
            res.setHeader('Content-Length', String(range.end - range.start + 1));
            res.flushHeaders();
            if (isHeadRequest) {
              res.end();
              return;
            }
            const gridRangeStream = mongoGridFs.openDownloadStreamByName(safeBasename, {
              start: range.start,
              end: range.end + 1,
            });
            gridRangeStream.on('error', () => {
              if (!res.headersSent) res.status(500).end();
              else res.destroy();
            });
            res.on('close', () => {
              if (!res.writableEnded) gridRangeStream.destroy();
            });
            gridRangeStream.pipe(res);
            return;
          }

          if (totalLen > 0) {
            res.setHeader('Content-Length', String(totalLen));
          }
          res.flushHeaders();
          if (isHeadRequest) {
            res.end();
            return;
          }

          const gridStream = mongoGridFs.openDownloadStreamByName(safeBasename);
          const canWarmDisk =
            resolvedPath.startsWith(UPLOADS_DIR + path.sep) &&
            !pendingGridFsWarms.has(safeBasename) &&
            !activeGridFsTeeWrites.has(safeBasename);
          const tmpPath = `${resolvedPath}.${crypto.randomUUID().slice(0, 6)}.warm`;
          if (canWarmDisk) activeGridFsTeeWrites.add(safeBasename);
          const diskOut = canWarmDisk ? fs.createWriteStream(tmpPath) : null;
          let diskOutFailed = false;
          if (diskOut) {
            diskOut.on('error', () => {
              diskOutFailed = true;
              activeGridFsTeeWrites.delete(safeBasename);
              fs.promises.unlink(tmpPath).catch(() => {});
            });
          }
          const ramChunks: Buffer[] = [];
          let ramBytes = 0;
          let streamFailed = false;

          res.on('drain', () => {
            if (!streamFailed) gridStream.resume();
          });

          gridStream.on('data', (chunk: Buffer) => {
            const ok = res.write(chunk);
            if (!ok) {
              gridStream.pause();
            }
            if (diskOut && !diskOutFailed && !diskOut.destroyed) {
              diskOut.write(chunk);
            }
            if (ramBytes >= 0 && ramBytes + chunk.byteLength <= HOT_PACKAGE_MAX_FILE_BYTES) {
              ramChunks.push(chunk);
              ramBytes += chunk.byteLength;
            } else {
              ramBytes = -1;
              ramChunks.length = 0;
            }
          });

          gridStream.on('end', () => {
            if (!res.writableEnded) res.end();
            if (!streamFailed && ramBytes > 0 && ramChunks.length > 0) {
              setHotPackage(safeBasename, Buffer.concat(ramChunks, ramBytes), Date.now());
            }
            if (diskOut) {
              if (diskOutFailed || diskOut.destroyed) {
                activeGridFsTeeWrites.delete(safeBasename);
                fs.promises.unlink(tmpPath).catch(() => {});
              } else {
                diskOut.end(() => {
                  activeGridFsTeeWrites.delete(safeBasename);
                  if (!streamFailed && !diskOutFailed && !fs.existsSync(resolvedPath)) {
                    fs.promises.rename(tmpPath, resolvedPath).catch(() => {
                      fs.promises.unlink(tmpPath).catch(() => {});
                    });
                  } else {
                    fs.promises.unlink(tmpPath).catch(() => {});
                  }
                });
              }
            }
          });

          gridStream.on('error', () => {
            streamFailed = true;
            activeGridFsTeeWrites.delete(safeBasename);
            if (diskOut) {
              diskOut.destroy();
              fs.promises.unlink(tmpPath).catch(() => {});
            }
            if (!res.headersSent) res.status(500).end();
            else res.destroy();
          });

          res.on('close', () => {
            if (!res.writableEnded) {
              streamFailed = true;
              activeGridFsTeeWrites.delete(safeBasename);
              gridStream.destroy();
              if (diskOut) {
                diskOut.destroy();
                fs.promises.unlink(tmpPath).catch(() => {});
              }
            }
          });
          return;
        }
      }

      res.status(404).json({ error: `Uploaded ${ext} package was not found on server.` });
      return;
    }

    if (isSafeHttpUrl(mod.downloadUrl)) {
      let targetUrl = mod.downloadUrl.trim();
      const isHttpsReq = req.secure || req.headers['x-forwarded-proto'] === 'https';
      if (isHttpsReq && targetUrl.toLowerCase().startsWith('http://')) {
        try {
          const parsed = new URL(targetUrl);
          if (
            parsed.hostname !== 'localhost' &&
            parsed.hostname !== '127.0.0.1' &&
            parsed.hostname !== '[::1]'
          ) {
            parsed.protocol = 'https:';
            targetUrl = parsed.toString();
          }
        } catch {
          // keep original URL
        }
      }
      if (req.method === 'HEAD') {
        res.status(200).setHeader('X-Download-Mode', 'external-url').end();
        return;
      }
      res.redirect(targetUrl);
      return;
    }

    res.status(404).json({ error: 'No valid download source attached to this mod.' });
  });

  app.patch('/api/mods/:id/package', requireAdmin, async (req, res) => {
    const modId = Number(req.params.id);
    if (!Number.isFinite(modId) || modId <= 0) {
      res.status(400).json({ error: 'Invalid mod ID.' });
      return;
    }

    const idx = await findOrLoadModIndex(modId);
    if (idx === -1) {
      res.status(404).json({ error: 'Mod not found.' });
      return;
    }

    const body = req.body || {};
    const slot: 'primary' | 'extra' = body.slot === 'extra' ? 'extra' : 'primary';
    const rawZipFile: ZipPackageMeta | null =
      body.zipFile && typeof body.zipFile.storedName === 'string' ? body.zipFile : null;
    const zipFile: ZipPackageMeta | null = rawZipFile
      ? {
          ...rawZipFile,
          originalName: sanitizeZipFilename(rawZipFile.originalName || rawZipFile.storedName),
        }
      : null;

    if (slot === 'primary' && !zipFile) {
      res.status(400).json({ error: 'Valid .zip, .apk, or .lua package metadata is required.' });
      return;
    }

    if (zipFile) {
      if (zipFile.storedName.startsWith('local-idb:')) {
        res.status(400).json({
          error: 'Offline-only packages cannot be attached to an online store mod. Turn on Use Internet.',
        });
        return;
      }

      const candidatePath = path.resolve(UPLOADS_DIR, path.basename(zipFile.storedName));
      const existsLocally =
        candidatePath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(candidatePath);
      if (!existsLocally && dbBackend !== 'mongodb') {
        res.status(400).json({ error: 'Uploaded .zip/.apk/.lua package was not found on server.' });
        return;
      }
    }

    if (slot === 'extra') {
      const previousExtraName = db.mods[idx].extraZipFile?.storedName;
      db.mods[idx] = {
        ...db.mods[idx],
        downloadUrl:
          db.mods[idx].zipFile || zipFile
            ? `/api/mods/${modId}/download`
            : db.mods[idx].downloadUrl,
        extraZipFile: zipFile,
      };
      if (previousExtraName && previousExtraName !== zipFile?.storedName) {
        cleanupUnreferencedZip(previousExtraName);
      }
      pushLog(
        'upload',
        zipFile
          ? `Updated "${db.mods[idx].title}" companion package -> ${zipFile.originalName} (${zipFile.sizeFormatted})`
          : `Removed companion package from "${db.mods[idx].title}"`
      );
      saveDb({ mods: true, state: true });
      res.json({ ok: true, mod: db.mods[idx] });
      return;
    }

    const previousZipName = db.mods[idx].zipFile?.storedName;
    const nextSize =
      typeof body.size === 'string' && body.size.trim()
        ? body.size.trim()
        : zipFile?.sizeFormatted || db.mods[idx].size;

    db.mods[idx] = {
      ...db.mods[idx],
      size: nextSize,
      downloadUrl: `/api/mods/${modId}/download`,
      zipFile,
    };

    if (previousZipName && previousZipName !== zipFile?.storedName) {
      cleanupUnreferencedZip(previousZipName);
    }

    pushLog('upload', `Updated "${db.mods[idx].title}" package -> ${zipFile!.originalName} (${zipFile!.sizeFormatted})`);
    saveDb({ mods: true, state: true });
    if (dbBackend === 'mongodb') {
      await Promise.race([
        flushMongoWrites(),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]);
    }
    res.json({ ok: true, mod: db.mods[idx] });
  });

  app.post('/api/mods', requireAdmin, async (req, res) => {
    const body = req.body || {};
    const rawPrimary: ZipPackageMeta | null =
      body.zipFile && typeof body.zipFile.storedName === 'string' ? body.zipFile : null;
    let zipFile: ZipPackageMeta | null = rawPrimary
      ? {
          ...rawPrimary,
          originalName: sanitizeZipFilename(rawPrimary.originalName || rawPrimary.storedName),
        }
      : null;

    if (zipFile) {
      if (zipFile.storedName.startsWith('local-idb:')) {
        res.status(400).json({
          error: 'Offline-only packages cannot be published to the online store. Upload with internet enabled.',
        });
        return;
      }
      const candidatePath = path.resolve(UPLOADS_DIR, path.basename(zipFile.storedName));
      const existsLocally =
        candidatePath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(candidatePath);
      if (!existsLocally && dbBackend !== 'mongodb') {
        res.status(400).json({ error: 'Referenced .zip/.apk/.lua package does not exist on server.' });
        return;
      }
    }

    const normalizedExternalUrl =
      typeof body.downloadUrl === 'string'
        ? normalizeExternalDownloadUrl(body.downloadUrl)
        : '';
    const normalizedMediafireUrl =
      typeof body.mediafireUrl === 'string'
        ? normalizeExternalDownloadUrl(body.mediafireUrl)
        : '';

    if (normalizedMediafireUrl && !isSafeHttpUrl(normalizedMediafireUrl)) {
      res.status(400).json({ error: 'MediaFire link must be a valid http(s) URL.' });
      return;
    }

    const validation = validateModInput({
      title: body.title,
      game: body.game,
      category: body.category,
      desc: body.desc,
      downloadUrl: normalizedExternalUrl || normalizedMediafireUrl,
      hasZipFile: Boolean(zipFile),
      youtubeUrl: body.youtubeUrl,
    });

    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const filteredImages: string[] = Array.isArray(body.images)
      ? body.images.filter(
          (i: unknown) => typeof i === 'string' && isSafeImageOrUrl(i.trim(), true)
        )
      : [];
    const images: string[] =
      filteredImages.length > 0
        ? filteredImages
        : [
            'https://images.unsplash.com/photo-1542751371-adc38448a05e?auto=format&fit=crop&w=900&q=80',
          ];

    const features: string[] = Array.isArray(body.features)
      ? body.features.filter((f: unknown) => typeof f === 'string' && f.trim().length > 0)
      : [];

    const editId = body.id ? Number(body.id) : null;

    if (editId && Number.isFinite(editId) && editId > 0) {
      const idx = await findOrLoadModIndex(editId);
      const finalDownloadUrl = zipFile
        ? `/api/mods/${editId}/download`
        : normalizedExternalUrl || normalizedMediafireUrl;

      if (idx === -1) {
        const upsertedMod: ModItem = {
          id: editId,
          title: String(body.title).trim(),
          game: String(body.game).trim(),
          category: String(body.category).trim(),
          desc: String(body.desc).trim(),
          img: images[0],
          images,
          author: typeof body.author === 'string' && body.author.trim() ? body.author.trim() : 'Loch',
          version:
            typeof body.version === 'string' && body.version.trim() ? body.version.trim() : '1.0',
          size:
            typeof body.size === 'string' && body.size.trim()
              ? body.size.trim()
              : zipFile
              ? zipFile.sizeFormatted
              : '15MB',
          badge: body.badge || 'NEW',
          features,
          youtubeUrl: typeof body.youtubeUrl === 'string' ? body.youtubeUrl.trim() : '',
          downloadUrl: finalDownloadUrl,
          mediafireUrl: normalizedMediafireUrl,
          zipFile,
          extraZipFile: null,
          disableDownload: Boolean(body.disableDownload),
        };
        db.mods.unshift(upsertedMod);
        if (!db.stats.mods[String(editId)]) {
          db.stats.mods[String(editId)] = { downloads: 0, loves: 0, ratings: 0 };
        }
        pushLog('upload', `Synced & saved "${upsertedMod.title}"`);
        saveDb();
        res.json({ ok: true, mod: upsertedMod });
        return;
      }

      const previousZipName = db.mods[idx].zipFile?.storedName;
      const previousExtraZipName = db.mods[idx].extraZipFile?.storedName;

      db.mods[idx] = {
        ...db.mods[idx],
        title: String(body.title).trim(),
        game: String(body.game).trim(),
        category: String(body.category).trim(),
        desc: String(body.desc).trim(),
        img: images[0],
        images,
        author: typeof body.author === 'string' && body.author.trim() ? body.author.trim() : 'Loch',
        version:
          typeof body.version === 'string' && body.version.trim() ? body.version.trim() : '1.0',
        size:
          typeof body.size === 'string' && body.size.trim()
            ? body.size.trim()
            : zipFile
            ? zipFile.sizeFormatted
            : '15MB',
        badge: body.badge || db.mods[idx].badge || 'NEW',
        features,
        youtubeUrl: typeof body.youtubeUrl === 'string' ? body.youtubeUrl.trim() : '',
        downloadUrl: finalDownloadUrl,
        mediafireUrl: normalizedMediafireUrl,
        zipFile,
        extraZipFile: null,
        disableDownload: Boolean(body.disableDownload),
      };

      if (previousZipName && previousZipName !== zipFile?.storedName) {
        cleanupUnreferencedZip(previousZipName);
      }
      if (previousExtraZipName) {
        cleanupUnreferencedZip(previousExtraZipName);
      }

      saveDb({ mods: true, state: true });
      if (dbBackend === 'mongodb') {
        await Promise.race([
          flushMongoWrites(),
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ]);
      }
      res.json({ ok: true, mod: db.mods[idx] });
      return;
    }

    const newId = Date.now();
    const newMod: ModItem = {
      id: newId,
      title: String(body.title).trim(),
      game: String(body.game).trim(),
      category: String(body.category).trim(),
      desc: String(body.desc).trim(),
      img: images[0],
      images,
      author: typeof body.author === 'string' && body.author.trim() ? body.author.trim() : 'Loch',
      version: typeof body.version === 'string' && body.version.trim() ? body.version.trim() : '1.0',
      size:
        typeof body.size === 'string' && body.size.trim()
          ? body.size.trim()
          : zipFile
          ? zipFile.sizeFormatted
          : '15MB',
      badge: body.badge || 'NEW',
      features,
      youtubeUrl: typeof body.youtubeUrl === 'string' ? body.youtubeUrl.trim() : '',
      downloadUrl: zipFile
        ? `/api/mods/${newId}/download`
        : normalizedExternalUrl || normalizedMediafireUrl,
      mediafireUrl: normalizedMediafireUrl,
      zipFile,
      extraZipFile: null,
      disableDownload: Boolean(body.disableDownload),
    };

    db.mods.unshift(newMod);
    db.stats.mods[String(newId)] = { downloads: 0, loves: 0, ratings: 0 };
    pushLog(
      'upload',
      zipFile && normalizedMediafireUrl
        ? `Published "${newMod.title}" with ${zipFile.originalName} + MediaFire link`
        : zipFile
        ? `Published "${newMod.title}" with ${zipFile.originalName}`
        : `Published "${newMod.title}"`
    );
    saveDb({ mods: true, state: true });
    if (dbBackend === 'mongodb') {
      await Promise.race([
        flushMongoWrites(),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]);
    }

    res.json({ ok: true, mod: newMod });
  });

  app.post('/api/mods/:id/toggle-download', requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    const idx = await findOrLoadModIndex(id);
    if (idx === -1) {
      res.status(404).json({ error: 'Mod not found.' });
      return;
    }
    const nextDisabled = !Boolean(db.mods[idx].disableDownload);
    db.mods[idx] = {
      ...db.mods[idx],
      disableDownload: nextDisabled,
    };
    pushLog(
      'upload',
      `${nextDisabled ? 'Disabled' : 'Enabled'} download for "${db.mods[idx].title}"`
    );
    saveDb({ mods: true, state: true });
    res.json({ ok: true, mod: db.mods[idx], disableDownload: nextDisabled });
  });

  app.delete('/api/mods/:id', requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    const idx = await findOrLoadModIndex(id);
    if (idx === -1) {
      res.status(404).json({ error: 'Mod not found.' });
      return;
    }
    const [removed] = db.mods.splice(idx, 1);
    delete db.stats.mods[String(id)];
    if (removed.zipFile?.storedName) {
      cleanupUnreferencedZip(removed.zipFile.storedName);
    }
    if (removed.extraZipFile?.storedName) {
      cleanupUnreferencedZip(removed.extraZipFile.storedName);
    }
    saveDb({ mods: true, state: true });
    if (dbBackend === 'mongodb') {
      await Promise.race([
        flushMongoWrites(),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]);
    }
    res.json({ ok: true });
  });

  // ==========================================
  // Owner-Only Render Project .zip Bundle & JSON Backup / Restore
  // ==========================================
  app.get('/api/owner/export-render-zip', requireOwner, (_req, res) => {
    try {
      const entries = collectRenderProjectEntries();
      const archiveBytes = buildZipArchive(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="lmod-free-render.zip"');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(Buffer.from(archiveBytes));
    } catch {
      res.status(500).json({ error: 'Failed to package Render project archive.' });
    }
  });

  app.get('/api/owner/backup', requireOwner, (_req, res) => {
    const filename = `lmod-free-backup-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(
      JSON.stringify(
        {
          exportedAt: Date.now(),
          schemaVersion: 2,
          data: db,
        },
        null,
        2
      )
    );
  });

  app.post('/api/owner/restore', requireOwner, async (req, res) => {
    const rawCandidate =
      req.body && typeof req.body === 'object' && 'data' in req.body
        ? (req.body as { data?: unknown }).data
        : req.body;

    if (!rawCandidate || typeof rawCandidate !== 'object') {
      res.status(400).json({ error: 'Invalid backup JSON structure.' });
      return;
    }

    const candidate = rawCandidate as Partial<DatabaseSchema>;
    if (!Array.isArray(candidate.mods) && !candidate.stats && !candidate.settings) {
      res.status(400).json({ error: 'Backup JSON does not contain LMOD-FREE store data.' });
      return;
    }

    db = normalizeDatabase({
      settings: (candidate.settings || db.settings) as SiteSettings,
      mods: Array.isArray(candidate.mods) ? candidate.mods : db.mods,
      stats: (candidate.stats || db.stats) as StatsData,
      users: Array.isArray(candidate.users) ? candidate.users : db.users,
    });

    pushLog('upload', `Owner restored store backup (${db.mods.length} mods)`);
    pendingStatDeltas = createEmptyPendingStatDeltas();
    saveDb({ state: true, mods: true, users: true, statsOverwrite: true });
    if (dbBackend === 'mongodb') {
      await flushMongoWrites();
    }

    res.json({
      ok: true,
      modsCount: db.mods.length,
      visits: db.stats.visits,
      downloads: db.stats.global_downloads,
    });
  });

  // ==========================================
  // Device Auth, Users (Owner Block/Delete) & Stats
  // ==========================================
  const geoCountryCache = new Map<string, string>();

  function extractClientIp(req: Request): string {
    const cfIp = typeof req.headers['cf-connecting-ip'] === 'string' ? req.headers['cf-connecting-ip'] : '';
    const forwarded =
      typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0]
        : '';
    const realIp = typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : '';
    const raw = (cfIp || forwarded || realIp || req.ip || '').trim();
    return raw.replace(/^::ffff:/i, '');
  }

  function isPrivateOrLoopbackIp(ip: string): boolean {
    if (!ip) return true;
    if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
    if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
    if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(ip)) return true;
    if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80')) return true;
    return false;
  }

  async function resolveRealCountry(req: Request, clientHintCountry?: string): Promise<string> {
    const headerCandidates = [
      req.headers['cf-ipcountry'],
      req.headers['x-vercel-ip-country'],
      req.headers['x-appengine-country'],
      req.headers['x-country-code'],
      req.headers['x-geo-country'],
    ];
    for (const h of headerCandidates) {
      if (typeof h === 'string') {
        const code = h.trim().toUpperCase();
        if (/^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'T1' && code !== 'ZZ') {
          return code;
        }
      }
    }

    const ip = extractClientIp(req);
    if (ip && !isPrivateOrLoopbackIp(ip)) {
      const cached = geoCountryCache.get(ip);
      if (cached) return cached;
      try {
        const resp = await fetch(`https://api.country.is/${encodeURIComponent(ip)}`, {
          signal: AbortSignal.timeout(1400),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { country?: string };
          const code = typeof data?.country === 'string' ? data.country.trim().toUpperCase() : '';
          if (/^[A-Z]{2}$/.test(code)) {
            geoCountryCache.set(ip, code);
            return code;
          }
        }
      } catch {
        // fallback cleanly to client timezone hint
      }
    }

    const hint = (clientHintCountry || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(hint) && hint !== 'UN') {
      return hint;
    }
    return 'UN';
  }

  app.get('/api/geo', async (req, res) => {
    const country = await resolveRealCountry(req);
    res.json({ country });
  });

  app.post('/api/auth-device', async (req, res) => {
    const deviceId =
      typeof req.body?.deviceId === 'string'
        ? req.body.deviceId.slice(0, 128)
        : `dev-${Date.now()}`;
    const rawCountryHint =
      typeof req.body?.country === 'string' ? req.body.country.slice(0, 4).toUpperCase() : '';
    const device =
      typeof req.body?.device === 'string' ? req.body.device.slice(0, 80) : 'Desktop PC';
    const version =
      typeof req.body?.version === 'string' ? req.body.version.slice(0, 60) : 'Unknown OS';
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const isOwnerReq = Boolean(req.body?.isOwner);

    const isOwnerTarget =
      isOwnerReq ||
      isOwnerDevice({ name: rawName, device, version, deviceId, isOwner: isOwnerReq });

    const resolvedCountry = await resolveRealCountry(
      req,
      rawCountryHint || (isOwnerTarget ? 'KH' : '')
    );
    const country =
      resolvedCountry !== 'UN'
        ? resolvedCountry
        : isOwnerTarget
        ? 'KH'
        : rawCountryHint || 'UN';

    let user = db.users.find((u) => u.deviceId === deviceId || (isOwnerTarget && isOwnerDevice(u)));

    if (isOwnerTarget) {
      const normalizedOwnerVersion =
        version && !version.startsWith('Android 10') && version !== 'Unknown OS'
          ? version
          : 'Android 12 (MIUI V14.0.6.0.SJECNXM)';
      if (user) {
        user.name = 'Owner';
        user.isOwner = true;
        user.isBlocked = false;
        user.country = country !== 'UN' ? country : user.country || 'KH';
        user.device = device || user.device;
        user.version = normalizedOwnerVersion;
        user.online = true;
        user.lastSeen = Date.now();
      } else {
        user = {
          id: crypto.randomUUID(),
          deviceId,
          name: 'Owner',
          country: country !== 'UN' ? country : 'KH',
          device,
          version: normalizedOwnerVersion,
          online: true,
          isBlocked: false,
          lastSeen: Date.now(),
          isOwner: true,
        };
        db.users.unshift(user);
        db.stats.total_users = db.users.length;
      }
    } else {
      if (user && user.isBlocked) {
        res.status(403).json({ blocked: true, error: 'Your device has been blocked by Owner.' });
        return;
      }

      if (!user) {
        user = {
          id: crypto.randomUUID(),
          deviceId,
          name: rawName || `Guest-${deviceId.slice(0, 5)}`,
          country,
          device,
          version,
          online: true,
          isBlocked: false,
          lastSeen: Date.now(),
          isOwner: false,
        };
        db.users.unshift(user);
        db.stats.total_users = db.users.length;
      } else {
        if (country !== 'UN') {
          user.country = country;
        }
        if (device && device !== 'Desktop PC') {
          user.device = device;
        } else if (!user.device) {
          user.device = device;
        }
        if (version && version !== 'Unknown OS') {
          user.version = version;
        }
        user.online = true;
        user.lastSeen = Date.now();
      }
    }

    db.users.sort((a, b) => {
      const aIs = isOwnerDevice(a);
      const bIs = isOwnerDevice(b);
      if (aIs && !bIs) return -1;
      if (!aIs && bIs) return 1;
      return 0;
    });

    saveDb();
    res.json({ ok: true, user });
  });

  app.post('/api/user-verify', (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const user = db.users.find((u) => u.id === id);
    if (!user) {
      res.json({ ok: true });
      return;
    }
    if (user.isBlocked && !isOwnerDevice(user)) {
      res.json({ ok: false, blocked: true });
      return;
    }
    user.online = true;
    user.lastSeen = Date.now();
    res.json({ ok: true });
  });

  app.post('/api/user-offline', (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const user = db.users.find((u) => u.id === id);
    if (user) {
      user.online = false;
      user.lastSeen = Date.now();
    }
    res.json({ ok: true });
  });

  app.get('/api/users', requireAdmin, (_req, res) => {
    const now = Date.now();
    const mapped = db.users.map((u) => {
      const isOwner = isOwnerDevice(u);
      return {
        ...u,
        name: isOwner ? 'Owner' : u.name,
        isOwner,
        isBlocked: isOwner ? false : u.isBlocked,
        online: Boolean(u.online && !u.isBlocked && now - u.lastSeen < 120_000),
      };
    });

    mapped.sort((a, b) => {
      if (a.isOwner && !b.isOwner) return -1;
      if (!a.isOwner && b.isOwner) return 1;
      return 0;
    });

    res.json(mapped);
  });

  app.post('/api/users/:id/block', requireOwner, (req, res) => {
    const id = String(req.params.id);
    const user = db.users.find((u) => String(u.id) === id);
    if (!user) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    if (isOwnerDevice(user)) {
      res.status(400).json({ error: 'Cannot block the Owner device.' });
      return;
    }
    user.isBlocked = !user.isBlocked;
    if (user.isBlocked) user.online = false;
    saveDb();
    res.json({ ok: true, isBlocked: user.isBlocked });
  });

  app.delete('/api/users/:id', requireOwner, (req, res) => {
    const id = String(req.params.id);
    const user = db.users.find((u) => String(u.id) === id);
    if (user && isOwnerDevice(user)) {
      res.status(400).json({ error: 'Cannot delete the Owner device.' });
      return;
    }
    const idx = db.users.findIndex((u) => String(u.id) === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    db.users.splice(idx, 1);
    db.stats.total_users = db.users.length;
    saveDb();
    res.json({ ok: true });
  });

  function resolveClientDeviceKey(req: Request): string {
    const bodyDeviceId =
      typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim().slice(0, 128) : '';
    if (bodyDeviceId) return bodyDeviceId;
    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
    const ip = req.ip || 'unknown';
    return `fp-${crypto.createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 20)}`;
  }

  app.get('/api/terminal', (_req, res) => {
    const now = Date.now();
    const onlineDevices = db.users
      .filter((u) => Boolean(u.online && !u.isBlocked && now - u.lastSeen < 120_000))
      .map((u) => ({
        name: u.name,
        device: u.device,
        version: u.version,
        country: u.country,
        lastSeen: u.lastSeen,
      }));

    res.json({
      onlineCount: onlineDevices.length,
      totalDevices: db.users.length,
      dbBackend,
      dbConfigured: Boolean(resolveMongoDbUri()),
      persistentStorage: dbBackend === 'mongodb',
      lastDbError,
      lastDbSyncAt,
      uptimeSec: Math.round(process.uptime()),
      visits: db.stats.visits,
      downloads: db.stats.global_downloads,
      loves: db.stats.global_loves,
      ratings: db.stats.global_ratings,
      modsCount: db.mods.length,
      onlineDevices,
      logs: db.stats.logs.slice(0, 30),
    });
  });

  app.get('/api/stats', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      visits: db.stats.visits,
      global_downloads: db.stats.global_downloads,
      global_loves: db.stats.global_loves,
      global_ratings: db.stats.global_ratings,
      total_users: db.users.length,
      resetEpoch: db.stats.resetEpoch ?? 1,
      visitsResetEpoch: db.stats.visitsResetEpoch ?? 1,
      downloadsResetEpoch: db.stats.downloadsResetEpoch ?? 1,
      lovesRatingsResetEpoch: db.stats.lovesRatingsResetEpoch ?? 1,
      mods: normalizeModStatsMap(db.stats.mods),
      logs: db.stats.logs,
    });
  });

  app.post('/api/stats/visit', (req, res) => {
    const deviceKey = resolveClientDeviceKey(req);
    const ledger = ensureDeviceLedger(db.stats.deviceLedger);
    db.stats.deviceLedger = ledger;

    const counted = recordUniqueDeviceVisit(ledger, deviceKey);
    if (counted) {
      db.stats.visits += 1;
      const userName =
        typeof req.body?.userName === 'string' ? req.body.userName.slice(0, 40) : 'Guest';
      pushLog('visit', `${userName} visited LMOD-FREE`);
      saveDb({ state: true });
    }
    res.json({ ok: true, counted });
  });

  app.post('/api/stats/log', (req, res) => {
    const type = req.body?.type === 'register' ? 'register' : 'visit';
    const userName =
      typeof req.body?.userName === 'string' ? req.body.userName.slice(0, 40) : 'Guest';
    if (type === 'register') {
      pushLog('register', `${userName} connected`);
      saveDb({ state: true });
    }
    res.json({ ok: true });
  });

  app.post('/api/stats/action/:type/:id', async (req, res) => {
    const rawType = req.params.type;
    if (rawType !== 'download' && rawType !== 'love' && rawType !== 'rating') {
      res.status(400).json({ error: 'Unsupported action type.' });
      return;
    }
    const actionType: 'download' | 'love' | 'rating' = rawType;

    const rawModId = String(req.params.id ?? '').trim();
    if (!/^\d+$/.test(rawModId)) {
      res.status(400).json({ error: 'Invalid mod ID.' });
      return;
    }
    const numericModId = Number(rawModId);
    if (!Number.isSafeInteger(numericModId) || numericModId <= 0) {
      res.status(400).json({ error: 'Invalid mod ID.' });
      return;
    }

    const modIdx = await findOrLoadModIndex(numericModId);
    const mod = modIdx !== -1 ? db.mods[modIdx] : undefined;
    if (!mod) {
      res.status(404).json({ error: 'Mod not found.' });
      return;
    }

    if (actionType === 'download') {
      if (!db.settings.downloadsEnabled) {
        res.status(403).json({ error: 'Downloads are temporarily disabled by Owner.' });
        return;
      }
      if (mod.disableDownload) {
        res.status(403).json({ error: `Download for "${mod.title}" has been disabled.` });
        return;
      }
    }

    const modKey = String(numericModId);
    const currentEntry = normalizeModStatsEntry(db.stats.mods[modKey]);
    const userName =
      typeof req.body?.userName === 'string' ? req.body.userName.slice(0, 40) : 'Guest';
    const rawDeviceKey = resolveClientDeviceKey(req);
    const safeDeviceKey = rawDeviceKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || 'anon';
    const ledger = ensureDeviceLedger(db.stats.deviceLedger);
    db.stats.deviceLedger = ledger;

    const counted = recordUniqueDeviceModAction(ledger, actionType, safeDeviceKey, modKey);
    if (!counted) {
      res.json({
        ok: true,
        counted: false,
        alreadyCounted: true,
        persistedToDb: dbBackend === 'mongodb',
        counts: {
          global_downloads: db.stats.global_downloads,
          global_loves: db.stats.global_loves,
          global_ratings: db.stats.global_ratings,
          mod: currentEntry,
        },
      });
      return;
    }

    if (actionType === 'download') {
      db.stats.global_downloads += 1;
      currentEntry.downloads += 1;
      pushLog('download', `${userName} downloaded "${mod.title}"`);
    } else if (actionType === 'love') {
      db.stats.global_loves += 1;
      currentEntry.loves += 1;
      pushLog('love', `${userName} loved "${mod.title}"`);
    } else {
      db.stats.global_ratings += 1;
      currentEntry.ratings += 1;
      pushLog('rating', `${userName} rated "${mod.title}"`);
    }
    db.stats.mods[modKey] = currentEntry;

    let persistedToDb = false;
    if (dbBackend === 'mongodb' && mongoStateColl) {
      const globalField =
        actionType === 'download'
          ? 'global_downloads'
          : actionType === 'love'
          ? 'global_loves'
          : 'global_ratings';
      const modField =
        actionType === 'download' ? 'downloads' : actionType === 'love' ? 'loves' : 'ratings';
      const ledgerField =
        actionType === 'download'
          ? 'downloadedByDevice'
          : actionType === 'love'
          ? 'lovedByDevice'
          : 'ratedByDevice';
      try {
        const updatedDoc = await mongoStateColl.findOneAndUpdate(
          { _id: 'global' },
          {
            $inc: {
              [`data.stats.${globalField}`]: 1,
              [`data.stats.mods.${modKey}.${modField}`]: 1,
            },
            $addToSet: {
              [`data.stats.deviceLedger.${ledgerField}.${safeDeviceKey}`]: modKey,
            },
            $set: {
              schemaVersion: 2,
              updatedAt: Date.now(),
              'data.stats.logs': db.stats.logs.slice(0, 60),
            },
            $setOnInsert: {
              'data.settings': db.settings,
              'data.stats.visits': db.stats.visits,
              'data.stats.total_users': db.users.length,
              'data.stats.resetEpoch': db.stats.resetEpoch ?? 1,
              'data.stats.visitsResetEpoch': db.stats.visitsResetEpoch ?? 1,
              'data.stats.downloadsResetEpoch': db.stats.downloadsResetEpoch ?? 1,
              'data.stats.lovesRatingsResetEpoch': db.stats.lovesRatingsResetEpoch ?? 1,
            },
          },
          { upsert: true, returnDocument: 'after' }
        );

        const remoteStats = updatedDoc?.data?.stats;
        if (remoteStats) {
          db.stats.global_downloads = Math.max(
            db.stats.global_downloads,
            Number(remoteStats.global_downloads) || 0
          );
          db.stats.global_loves = Math.max(
            db.stats.global_loves,
            Number(remoteStats.global_loves) || 0
          );
          db.stats.global_ratings = Math.max(
            db.stats.global_ratings,
            Number(remoteStats.global_ratings) || 0
          );
          const remoteModEntry = normalizeModStatsEntry(remoteStats.mods?.[modKey]);
          const localModEntry = normalizeModStatsEntry(db.stats.mods[modKey]);
          db.stats.mods[modKey] = {
            downloads: Math.max(localModEntry.downloads, remoteModEntry.downloads),
            loves: Math.max(localModEntry.loves, remoteModEntry.loves),
            ratings: Math.max(localModEntry.ratings, remoteModEntry.ratings),
          };
        }

        persistedToDb = true;
        lastDbSyncAt = Date.now();
        lastDbError = null;
      } catch (err) {
        addPendingStatDelta(pendingStatDeltas, actionType, modKey);
        lastDbError = sanitizeDbErrorMessage(err instanceof Error ? err.message : String(err));
        saveDb({ state: true });
      }
    } else {
      addPendingStatDelta(pendingStatDeltas, actionType, modKey);
      saveDb({ state: true });
    }

    res.json({
      ok: true,
      counted: true,
      persistedToDb,
      counts: {
        global_downloads: db.stats.global_downloads,
        global_loves: db.stats.global_loves,
        global_ratings: db.stats.global_ratings,
        mod: normalizeModStatsEntry(db.stats.mods[modKey]),
      },
    });
  });

  app.post('/api/stats/logs/clear', requireAdmin, (_req, res) => {
    db.stats.logs = [];
    saveDb({ state: true });
    res.json({ ok: true });
  });

  app.post('/api/stats/reset/all', requireOwner, async (_req, res) => {
    const removedZips = db.mods
      .flatMap((m) => [m.zipFile?.storedName, m.extraZipFile?.storedName])
      .filter((n): n is string => Boolean(n));
    db.mods = [];
    db.stats.visits = 0;
    db.stats.global_downloads = 0;
    db.stats.global_loves = 0;
    db.stats.global_ratings = 0;
    db.stats.mods = {};
    db.stats.logs = [];
    pendingStatDeltas = createEmptyPendingStatDeltas();
    const nextResetEpoch = Math.max((db.stats.resetEpoch ?? 1) + 1, Date.now());
    db.stats.deviceLedger = createEmptyDeviceLedger();
    db.stats.resetEpoch = nextResetEpoch;
    db.stats.visitsResetEpoch = nextResetEpoch;
    db.stats.downloadsResetEpoch = nextResetEpoch;
    db.stats.lovesRatingsResetEpoch = nextResetEpoch;
    for (const storedName of removedZips) {
      cleanupUnreferencedZip(storedName);
    }
    saveDb({ state: true, mods: true, statsOverwrite: true });
    if (dbBackend === 'mongodb') {
      await flushMongoWrites();
    }
    res.json({ ok: true, resetEpoch: nextResetEpoch });
  });

  app.post('/api/stats/reset/:field', requireOwner, async (req, res) => {
    const field = req.params.field;
    const allowed = [
      'visits',
      'visits_minus_one',
      'global_downloads',
      'global_loves_ratings',
      'mods',
    ];
    if (!allowed.includes(field)) {
      res.status(400).json({ error: 'Invalid reset field.' });
      return;
    }

    const ledger = ensureDeviceLedger(db.stats.deviceLedger);
    db.stats.deviceLedger = ledger;

    if (field === 'visits') {
      db.stats.visits = 0;
      ledger.visitedDevices = [];
      db.stats.visitsResetEpoch = Math.max((db.stats.visitsResetEpoch ?? 1) + 1, Date.now());
    } else if (field === 'visits_minus_one') {
      db.stats.visits = Math.max(0, db.stats.visits - 1);
    } else if (field === 'global_downloads') {
      db.stats.global_downloads = 0;
      ledger.downloadedByDevice = {};
      pendingStatDeltas.downloads = 0;
      db.stats.downloadsResetEpoch = Math.max((db.stats.downloadsResetEpoch ?? 1) + 1, Date.now());
      for (const k of Object.keys(db.stats.mods)) {
        db.stats.mods[k].downloads = 0;
      }
      for (const k of Object.keys(pendingStatDeltas.mods)) {
        pendingStatDeltas.mods[k].downloads = 0;
      }
    } else if (field === 'global_loves_ratings') {
      db.stats.global_loves = 0;
      db.stats.global_ratings = 0;
      pendingStatDeltas.loves = 0;
      pendingStatDeltas.ratings = 0;
      ledger.lovedByDevice = {};
      ledger.ratedByDevice = {};
      db.stats.lovesRatingsResetEpoch = Math.max(
        (db.stats.lovesRatingsResetEpoch ?? 1) + 1,
        Date.now()
      );
      for (const k of Object.keys(db.stats.mods)) {
        db.stats.mods[k].loves = 0;
        db.stats.mods[k].ratings = 0;
      }
      for (const k of Object.keys(pendingStatDeltas.mods)) {
        pendingStatDeltas.mods[k].loves = 0;
        pendingStatDeltas.mods[k].ratings = 0;
      }
    } else if (field === 'mods') {
      const removedZips = db.mods
        .flatMap((m) => [m.zipFile?.storedName, m.extraZipFile?.storedName])
        .filter((n): n is string => Boolean(n));
      db.mods = [];
      db.stats.mods = {};
      pendingStatDeltas.mods = {};
      for (const storedName of removedZips) {
        cleanupUnreferencedZip(storedName);
      }
    }

    saveDb({ state: true, mods: field === 'mods', statsOverwrite: true });
    if (dbBackend === 'mongodb') {
      await flushMongoWrites();
    }
    res.json({
      ok: true,
      resetEpoch: db.stats.resetEpoch ?? 1,
      visitsResetEpoch: db.stats.visitsResetEpoch ?? 1,
      downloadsResetEpoch: db.stats.downloadsResetEpoch ?? 1,
      lovesRatingsResetEpoch: db.stats.lovesRatingsResetEpoch ?? 1,
    });
  });

  // ==========================================
  // Vite Middleware (Dev) or Static Dist (Prod / Render)
  // ==========================================
  const hasProdBuild = fs.existsSync(path.resolve(ROOT_DIR, 'dist', 'index.html'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (Boolean(process.env.RENDER) && hasProdBuild);
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    const indexHtmlPath = path.resolve(distDir, 'index.html');
    const assetsDir = path.resolve(distDir, 'assets');

    if (!fs.existsSync(indexHtmlPath)) {
      console.error(`Missing production build at ${indexHtmlPath}. Run "npm run build" before starting.`);
    }

    // Serve hashed Vite assets with immutable caching and strict 404 on missing files
    app.use(
      '/assets',
      express.static(assetsDir, {
        maxAge: '1y',
        immutable: true,
        fallthrough: false,
      })
    );
    app.use('/assets', (_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.status(404).type('text/plain').send('Asset not found');
    });

    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (base === 'index.html' || base === 'sw.js') {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          }
        },
      })
    );

    app.get('*', (req, res) => {
      // Never return index.html for missing static asset/file extensions
      if (/\.(js|mjs|css|map|png|jpe?g|webp|gif|svg|ico|json|woff2?|ttf|txt|xml)$/i.test(req.path)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).type('text/plain').send('Application build missing. Run npm run build.');
        return;
      }
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(indexHtmlPath);
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `LMOD-FREE server running at http://0.0.0.0:${PORT} [db=${dbBackend}, persistent=${dbBackend === 'mongodb'}]`
    );
    void warmAllPackagesIntoRam().catch(() => {});
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`HTTP server error on port ${PORT}:`, err?.message || err);
    if (err?.code === 'EADDRINUSE') {
      process.exit(1);
    }
  });
  // Allow large 1 GB .zip uploads without premature HTTP socket timeout and keep sockets warm for parallel Range streams
  server.requestTimeout = 0;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let shuttingDown = false;
  async function handleGracefulShutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; flushing MONGODB_URL writes before exit...`);
    if (mongoReconnectTimer) {
      clearInterval(mongoReconnectTimer);
      mongoReconnectTimer = null;
    }
    if (mongoRetryTimer) {
      clearTimeout(mongoRetryTimer);
      mongoRetryTimer = null;
    }

    await Promise.race([
      Promise.allSettled([
        dbBackend === 'mongodb' ? flushMongoWrites() : Promise.resolve(),
        ...Array.from(pendingGridFsUploads.values()),
      ]),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);

    if (mongoClient) {
      await mongoClient.close().catch(() => {});
    }
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1500).unref();
  }

  process.once('SIGTERM', () => void handleGracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => void handleGracefulShutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (caught):', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception (caught):', err);
});

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
