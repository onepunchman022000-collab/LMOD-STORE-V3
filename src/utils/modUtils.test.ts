import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ZIP_UPLOAD_BYTES,
  addPendingStatDelta,
  applyPendingStatDeltasToStats,
  createEmptyDeviceLedger,
  createEmptyPendingStatDeltas,
  recordUniqueDeviceVisit,
  recordUniqueDeviceModAction,
  formatFileSize,
  isZipMagicBytes,
  inspectZipCentralDirectory,
  sanitizeZipFilename,
  ensureHttpsUrl,
  isSafeHttpUrl,
  getYouTubeId,
  timeAgo,
  filterModsByCategory,
  validateModInput,
  crc32,
  buildZipArchive,
  planZipUploadChunks,
  formatUploadSpeed,
  formatEta,
  deriveModTitleFromZipName,
  computeFastFileSha256,
  getModDownloadFilename,
  getModPackageExtension,
  getModPackages,
  getPackageExtension,
  getPackageMimeType,
  modMatchesFormatFilter,
  normalizeExternalDownloadUrl,
  normalizeModStatsMap,
  normalizeMongoConnectionUri,
  normalizePackageFilename,
  stripMongoUriQueryPositions,
  detectCountryFromTimezone,
} from './modUtils';
import {
  clearOfflineStatsField,
  getCachedServerStats,
  hasOfflineModAction,
  mergeStatsWithOffline,
  recordOfflineModAction,
  saveCachedServerStats,
  syncOfflineStatsEpoch,
} from './offlineStore';
import type { ModItem } from '../types/mod';

/**
 * Builds a minimal valid uncompressed ZIP buffer containing one named file entry
 * so unit tests can verify central-directory parsing without external dependencies.
 */
function buildSampleZipBuffer(filename: string, contentText: string): Uint8Array {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(filename);
  const dataBytes = encoder.encode(contentText);

  const localHeaderLen = 30 + nameBytes.length;
  const cdOffset = localHeaderLen + dataBytes.length;
  const cdLen = 46 + nameBytes.length;
  const eocdLen = 22;
  const totalLen = cdOffset + cdLen + eocdLen;

  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);

  // Local file header (PK\x03\x04)
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint32(18, dataBytes.length, true);
  view.setUint32(22, dataBytes.length, true);
  view.setUint16(26, nameBytes.length, true);
  buf.set(nameBytes, 30);
  buf.set(dataBytes, localHeaderLen);

  // Central directory header (PK\x01\x02)
  view.setUint32(cdOffset, 0x02014b50, true);
  view.setUint16(cdOffset + 4, 20, true);
  view.setUint16(cdOffset + 6, 20, true);
  view.setUint32(cdOffset + 20, dataBytes.length, true);
  view.setUint32(cdOffset + 24, dataBytes.length, true);
  view.setUint16(cdOffset + 28, nameBytes.length, true);
  view.setUint32(cdOffset + 42, 0, true);
  buf.set(nameBytes, cdOffset + 46);

  // End of central directory (PK\x05\x06)
  const eocdOffset = cdOffset + cdLen;
  view.setUint32(eocdOffset, 0x06054b50, true);
  view.setUint16(eocdOffset + 8, 1, true);
  view.setUint16(eocdOffset + 10, 1, true);
  view.setUint32(eocdOffset + 12, cdLen, true);
  view.setUint32(eocdOffset + 16, cdOffset, true);

  return buf;
}

test('formatFileSize formats bytes, KB, MB, and GB cleanly', () => {
  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(1536), '1.5 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2 MB');
  assert.equal(formatFileSize(1.5 * 1024 * 1024 * 1024), '1.5 GB');
});

test('isZipMagicBytes validates ZIP signatures and rejects non-ZIP buffers', () => {
  assert.equal(isZipMagicBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04])), true);
  assert.equal(isZipMagicBytes(new Uint8Array([0x50, 0x4b, 0x05, 0x06])), true);
  assert.equal(isZipMagicBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46])), false); // PDF
  assert.equal(isZipMagicBytes(new Uint8Array([0x50, 0x4b])), false);
});

test('inspectZipCentralDirectory extracts entry count and preview names safely', () => {
  const zip = buildSampleZipBuffer('mods/menu_config.json', '{"enabled":true}');
  const result = inspectZipCentralDirectory(zip);
  assert.equal(result.valid, true);
  assert.equal(result.entryCount, 1);
  assert.deepEqual(result.entriesPreview, ['mods/menu_config.json']);

  const invalid = inspectZipCentralDirectory(new Uint8Array([1, 2, 3, 4, 5, 6]));
  assert.equal(invalid.valid, false);
  assert.equal(invalid.entryCount, 0);
});

test('sanitizeZipFilename blocks path traversal and preserves .zip/.apk/.lua extensions', () => {
  assert.equal(sanitizeZipFilename('../../etc/passwd'), 'passwd.zip');
  assert.equal(sanitizeZipFilename('C:\\temp\\my mod v2.ZIP'), 'my_mod_v2.zip');
  assert.equal(sanitizeZipFilename('...hidden'), 'hidden.zip');
  assert.equal(sanitizeZipFilename('../evil/game-menu v1.APK'), 'game-menu_v1.apk');
  assert.equal(sanitizeZipFilename('auto_farm_script.LUA'), 'auto_farm_script.lua');

  assert.equal(normalizePackageFilename('  mod.apk  '), 'mod.apk');
  assert.equal(getPackageExtension('mod.APK'), '.apk');
  assert.equal(getPackageExtension('mod.lua'), '.lua');
  assert.equal(getPackageMimeType('.apk'), 'application/vnd.android.package-archive');
  assert.equal(getPackageMimeType('.lua'), 'text/x-lua; charset=utf-8');
  assert.equal(getPackageMimeType('.zip'), 'application/zip');
});

test('isSafeHttpUrl allows http/https and rejects javascript/data schemes', () => {
  assert.equal(isSafeHttpUrl('https://example.com/file.zip'), true);
  assert.equal(isSafeHttpUrl('http://localhost:3000/test'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeHttpUrl('not-a-url'), false);
  assert.equal(
    normalizeExternalDownloadUrl('  "www.mediafire.com/file/tv2wrbh7ags6o7w/Manok.apk/file"  '),
    'https://www.mediafire.com/file/tv2wrbh7ags6o7w/Manok.apk/file'
  );
  assert.equal(
    normalizeExternalDownloadUrl('https://www.mediafire.com/file/tv2wrbh7ags6o7w/Manok.apk/file\n'),
    'https://www.mediafire.com/file/tv2wrbh7ags6o7w/Manok.apk/file'
  );
  assert.equal(isSafeHttpUrl(normalizeExternalDownloadUrl('javascript:alert(1)')), false);
});

test('getYouTubeId extracts 11-char video ID from youtube.com and youtu.be URLs', () => {
  assert.equal(getYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(getYouTubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(getYouTubeId('https://evil.com/watch?v=dQw4w9WgXcQ'), null);
});

test('timeAgo formats relative elapsed timestamps', () => {
  const base = 1_700_000_000_000;
  assert.equal(timeAgo(base - 30_000, base), '30s ago');
  assert.equal(timeAgo(base - 5 * 60_000, base), '5m ago');
  assert.equal(timeAgo(base - 3 * 3600_000, base), '3h ago');
  assert.equal(timeAgo(base - 4 * 86400_000, base), '4d ago');
});

test('filterModsByCategory filters correctly and supports all', () => {
  const mods: ModItem[] = [
    {
      id: 1,
      title: 'A',
      game: 'G1',
      category: 'action',
      desc: 'D',
      img: '',
      images: [],
      author: 'Loch',
      version: '1.0',
      size: '5 MB',
      features: [],
      downloadUrl: 'https://example.com/a.zip',
    },
    {
      id: 2,
      title: 'B',
      game: 'G2',
      category: 'racing',
      desc: 'D',
      img: '',
      images: [],
      author: 'Loch',
      version: '1.0',
      size: '8 MB',
      features: [],
      downloadUrl: 'https://example.com/b.zip',
    },
  ];
  assert.equal(filterModsByCategory(mods, 'all').length, 2);
  assert.equal(filterModsByCategory(mods, 'racing').length, 1);
  assert.equal(filterModsByCategory(mods, 'racing')[0].title, 'B');
});

test('validateModInput validates required fields, zip/url source, and youtube URL', () => {
  assert.equal(
    validateModInput({
      title: 'Speed Mod',
      game: 'Racing X',
      category: 'racing',
      desc: 'Fast cars',
      hasZipFile: true,
    }).ok,
    true
  );
  assert.equal(
    validateModInput({
      title: 'Speed Mod',
      game: 'Racing X',
      category: 'racing',
      desc: 'Fast cars',
      downloadUrl: 'javascript:alert(1)',
      hasZipFile: false,
    }).ok,
    false
  );
  assert.equal(
    validateModInput({
      title: 'Speed Mod',
      game: 'Racing X',
      category: 'racing',
      desc: 'Fast cars',
      hasZipFile: true,
      youtubeUrl: 'https://evil.com/video',
    }).ok,
    false
  );
});

test('buildZipArchive produces valid ZIP with CRC32 and passes inspectZipCentralDirectory', () => {
  const helloBytes = new TextEncoder().encode('hello');
  assert.equal(crc32(helloBytes), 0x3610a686);

  const archive = buildZipArchive([
    { name: 'package.json', data: new TextEncoder().encode('{"name":"lmod-free"}') },
    { name: 'src/App.tsx', data: new TextEncoder().encode('export default function App() {}') },
  ]);

  assert.equal(isZipMagicBytes(archive), true);
  const info = inspectZipCentralDirectory(archive, 10);
  assert.equal(info.valid, true);
  assert.equal(info.entryCount, 2);
  assert.deepEqual(info.entriesPreview, ['package.json', 'src/App.tsx']);
});

test('MAX_ZIP_UPLOAD_BYTES equals 1000 GB (Unlimited)', () => {
  assert.equal(MAX_ZIP_UPLOAD_BYTES, 1000 * 1024 * 1024 * 1024);
  assert.equal(formatFileSize(MAX_ZIP_UPLOAD_BYTES), '1000 GB');
});

test('1-per-device deduplication counts visit, download, love, and rating only once per device', () => {
  const ledger = createEmptyDeviceLedger();

  assert.equal(recordUniqueDeviceVisit(ledger, 'dev-1'), true);
  assert.equal(recordUniqueDeviceVisit(ledger, 'dev-1'), false);
  assert.equal(recordUniqueDeviceVisit(ledger, 'dev-2'), true);

  assert.equal(recordUniqueDeviceModAction(ledger, 'download', 'dev-1', '101'), true);
  assert.equal(recordUniqueDeviceModAction(ledger, 'download', 'dev-1', '101'), false);
  assert.equal(recordUniqueDeviceModAction(ledger, 'download', 'dev-1', '102'), true);
  assert.equal(recordUniqueDeviceModAction(ledger, 'download', 'dev-2', '101'), true);

  assert.equal(recordUniqueDeviceModAction(ledger, 'love', 'dev-1', '101'), true);
  assert.equal(recordUniqueDeviceModAction(ledger, 'love', 'dev-1', '101'), false);

  assert.equal(recordUniqueDeviceModAction(ledger, 'rating', 'dev-1', '101'), true);
  assert.equal(recordUniqueDeviceModAction(ledger, 'rating', 'dev-1', '101'), false);
});

test('planZipUploadChunks selects raw mode <= 16MB and parallel 8MB chunks > 16MB', () => {
  const smallPlan = planZipUploadChunks(10 * 1024 * 1024);
  assert.equal(smallPlan.mode, 'raw');
  assert.equal(smallPlan.totalChunks, 1);
  assert.deepEqual(smallPlan.chunks, [{ index: 0, start: 0, end: 10 * 1024 * 1024 }]);

  const largeSize = 20 * 1024 * 1024 + 500;
  const largePlan = planZipUploadChunks(largeSize);
  assert.equal(largePlan.mode, 'chunked');
  assert.equal(largePlan.totalChunks, 3);
  assert.equal(largePlan.chunks[0].start, 0);
  assert.equal(largePlan.chunks[0].end, 8 * 1024 * 1024);
  assert.equal(largePlan.chunks[2].start, 16 * 1024 * 1024);
  assert.equal(largePlan.chunks[2].end, largeSize);
});

test('formatUploadSpeed, formatEta, and deriveModTitleFromZipName format cleanly', () => {
  assert.equal(formatUploadSpeed(0), '0 KB/s');
  assert.equal(formatUploadSpeed(512 * 1024), '512 KB/s');
  assert.equal(formatUploadSpeed(25.5 * 1024 * 1024), '25.5 MB/s');

  assert.equal(formatEta(0), '0s');
  assert.equal(formatEta(14.2), '15s');
  assert.equal(formatEta(75), '1m 15s');

  assert.equal(deriveModTitleFromZipName('ultra-mod_menu_v2.zip'), 'Ultra Mod Menu V2');
  assert.equal(deriveModTitleFromZipName('game_installer_v3.apk'), 'Game Installer V3');
  assert.equal(deriveModTitleFromZipName('aimbot_helper.lua'), 'Aimbot Helper');
  assert.equal(deriveModTitleFromZipName('.zip'), 'Mod Package');

  assert.equal(getPackageExtension('mod.APK'), '.apk');
  assert.equal(getPackageExtension('script.lua'), '.lua');
  assert.equal(getPackageExtension('bundle.zip'), '.zip');
  assert.equal(getPackageExtension('https://cdn.example.com/menu.apk?dl=1#v2'), '.apk');
  assert.equal(getPackageExtension('https://raw.example.com/aim.lua?token=abc'), '.lua');

  assert.equal(
    getModPackageExtension({
      zipFile: null,
      downloadUrl: 'https://cdn.example.com/mods/patch.lua?raw=1',
    }),
    '.lua'
  );
  assert.equal(
    getModPackageExtension({
      zipFile: null,
      downloadUrl: 'https://cdn.example.com/mods/client.apk?dl=1',
    }),
    '.apk'
  );
  assert.equal(
    getModPackageExtension({
      zipFile: null,
      downloadUrl: 'https://www.mediafire.com/file/abc123/Manok.apk/file',
    }),
    null
  );
  assert.equal(
    modMatchesFormatFilter(
      {
        zipFile: null,
        downloadUrl: 'https://www.mediafire.com/file/abc123/Manok.apk/file',
      },
      '.apk'
    ),
    false
  );
  assert.equal(
    getModPackageExtension({
      zipFile: null,
      downloadUrl: 'https://mediafire.com/file/abc123',
    }),
    null
  );
  assert.equal(
    getModDownloadFilename({
      title: 'Lua Aimbot',
      zipFile: null,
      downloadUrl: 'https://cdn.example.com/scripts/aimbot%20v2.lua?raw=1',
    }),
    'aimbot_v2.lua'
  );
});

test('getModPackages and modMatchesFormatFilter handle .apk + Links Mediafire cleanly', () => {
  const apkMeta = {
    storedName: 'pula_v8.apk',
    originalName: 'Manok_Na_Pula_v8.apk',
    sizeBytes: 120_000_000,
    sizeFormatted: '114.44 MB',
    sha256: 'a'.repeat(64),
    entryCount: 400,
    entriesPreview: ['AndroidManifest.xml'],
    uploadedAt: 1_700_000_000_000,
  };

  const apkWithMediafireMod = {
    zipFile: apkMeta,
    downloadUrl: '/api/mods/1/download',
    mediafireUrl: 'https://www.mediafire.com/file/tv2wrbh7ags6o7w/Manok.apk/file',
  };
  const pkgs = getModPackages(apkWithMediafireMod);
  assert.equal(pkgs.all.length, 1);
  assert.equal(pkgs.primary?.originalName, 'Manok_Na_Pula_v8.apk');
  assert.equal(pkgs.apk?.originalName, 'Manok_Na_Pula_v8.apk');

  assert.equal(modMatchesFormatFilter(apkWithMediafireMod, 'all'), true);
  assert.equal(modMatchesFormatFilter(apkWithMediafireMod, '.apk'), true);
  assert.equal(modMatchesFormatFilter(apkWithMediafireMod, '.zip'), false);
  assert.equal(modMatchesFormatFilter(apkWithMediafireMod, '.lua'), false);

  const externalLuaMod = {
    zipFile: null,
    downloadUrl: 'https://cdn.example.com/script.lua?dl=1',
  };
  assert.equal(modMatchesFormatFilter(externalLuaMod, '.lua'), true);
  assert.equal(modMatchesFormatFilter(externalLuaMod, '.apk'), false);
});

test('computeFastFileSha256 computes valid 64-char hex digest', async () => {
  const blob = new Blob([new TextEncoder().encode('lmod-free-fast-zip')]);
  const hash = await computeFastFileSha256(blob);
  assert.match(hash, /^[a-f0-9]{64}$/);
});

test('detectCountryFromTimezone resolves real country from timezone and locale', () => {
  assert.equal(detectCountryFromTimezone('Asia/Phnom_Penh', ['en-US']), 'KH');
  assert.equal(detectCountryFromTimezone('Asia/Bangkok', ['th-TH']), 'TH');
  assert.equal(detectCountryFromTimezone('America/New_York', ['en-US']), 'US');
  assert.equal(detectCountryFromTimezone('Europe/London', ['en-GB']), 'GB');
  assert.equal(detectCountryFromTimezone('', ['km-KH']), 'KH');
});

test('recordOfflineModAction increments downloads, loves, and ratings for local mods and merges with server stats', () => {
  const store = new Map<string, string>();
  const originalLocalStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
      key: (idx: number) => Array.from(store.keys())[idx] ?? null,
      get length() {
        return store.size;
      },
    },
  });

  try {
    clearOfflineStatsField('all');

    const dl1 = recordOfflineModAction('download', 9001, 'New Offline Mod', 'dev-a', 'Owner');
    const dlRepeat = recordOfflineModAction('download', 9001, 'New Offline Mod', 'dev-a', 'Owner');
    const love1 = recordOfflineModAction('love', 9001, 'New Offline Mod', 'dev-a', 'Owner');
    const loveRepeat = recordOfflineModAction('love', 9001, 'New Offline Mod', 'dev-a', 'Owner');
    const rate1 = recordOfflineModAction('rating', 9001, 'New Offline Mod', 'dev-a', 'Owner');
    const rateRepeat = recordOfflineModAction('rating', 9001, 'New Offline Mod', 'dev-a', 'Owner');
    const dlOtherDev = recordOfflineModAction('download', 9001, 'New Offline Mod', 'dev-b', 'Guest');

    assert.equal(dl1.counted, true);
    assert.equal(dlRepeat.counted, false);
    assert.equal(love1.counted, true);
    assert.equal(loveRepeat.counted, false);
    assert.equal(rate1.counted, true);
    assert.equal(rateRepeat.counted, false);
    assert.equal(dlOtherDev.counted, true);

    const merged = mergeStatsWithOffline({
      visits: 5,
      global_downloads: 10,
      global_loves: 4,
      global_ratings: 3,
      total_users: 2,
      resetEpoch: dl1.snapshot.resetEpoch,
      mods: { '100': { downloads: 10, loves: 4, ratings: 3 } },
      logs: [{ type: 'visit', time: '12:00:00', msg: 'Owner visited LMOD-FREE' }],
    });

    assert.equal(merged.global_downloads, 12);
    assert.equal(merged.global_loves, 5);
    assert.equal(merged.global_ratings, 4);
    assert.deepEqual(merged.mods['9001'], { downloads: 2, loves: 1, ratings: 1 });
    assert.deepEqual(merged.mods['100'], { downloads: 10, loves: 4, ratings: 3 });

    clearOfflineStatsField('global_downloads');
    const afterResetDl = mergeStatsWithOffline(null);
    assert.equal(afterResetDl.global_downloads, 0);
    assert.equal(afterResetDl.global_loves, 1);
    assert.equal(afterResetDl.global_ratings, 1);

    assert.equal(
      ensureHttpsUrl('http://cdn.example.com/mod.apk', 'https:'),
      'https://cdn.example.com/mod.apk'
    );
    assert.equal(
      ensureHttpsUrl('http://www.mediafire.com/file/abc123/mod.apk/file', 'https:'),
      'https://www.mediafire.com/file/abc123/mod.apk/file'
    );
    assert.equal(
      ensureHttpsUrl('http://localhost:3000/api/mods/1/download', 'https:'),
      'http://localhost:3000/api/mods/1/download'
    );
    assert.equal(
      ensureHttpsUrl('https://cdn.example.com/mod.apk', 'http:'),
      'https://cdn.example.com/mod.apk'
    );
  } finally {
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: originalLocalStorage,
      });
    }
  }
});

test('offline Downloads, Ratings, and Loves sum across mods and survive server epoch 1 restarts and visits resets', () => {
  const store = new Map<string, string>();
  const originalLocalStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
      key: (idx: number) => Array.from(store.keys())[idx] ?? null,
      get length() {
        return store.size;
      },
    },
  });

  try {
    // Simulate a previous reset bumping offline epoch to 2
    clearOfflineStatsField('all');

    recordOfflineModAction('download', 9101, 'Offline Mod A', 'dev-1', 'Owner');
    recordOfflineModAction('love', 9101, 'Offline Mod A', 'dev-1', 'Owner');
    recordOfflineModAction('rating', 9101, 'Offline Mod A', 'dev-1', 'Owner');

    recordOfflineModAction('download', 9102, 'Offline Mod B', 'dev-1', 'Owner');
    recordOfflineModAction('love', 9102, 'Offline Mod B', 'dev-1', 'Owner');
    recordOfflineModAction('rating', 9102, 'Offline Mod B', 'dev-1', 'Owner');

    assert.equal(hasOfflineModAction('download', 9101, 'dev-1'), true);
    assert.equal(hasOfflineModAction('love', 9101, 'dev-1'), true);
    assert.equal(hasOfflineModAction('rating', 9101, 'dev-1'), true);

    // Server restarts on Render with default resetEpoch: 1 and a visits reset — offline stats MUST NOT be wiped
    const mergedAfterRestart = mergeStatsWithOffline({
      visits: 0,
      global_downloads: 5,
      global_loves: 3,
      global_ratings: 2,
      total_users: 4,
      resetEpoch: 1,
      visitsResetEpoch: 999999,
      downloadsResetEpoch: 1,
      lovesRatingsResetEpoch: 1,
      mods: { '1': { downloads: 5, loves: 3, ratings: 2 } },
      logs: [],
    });

    assert.equal(mergedAfterRestart.global_downloads, 7);
    assert.equal(mergedAfterRestart.global_loves, 5);
    assert.equal(mergedAfterRestart.global_ratings, 4);
    assert.deepEqual(mergedAfterRestart.mods['9101'], { downloads: 1, loves: 1, ratings: 1 });
    assert.deepEqual(mergedAfterRestart.mods['9102'], { downloads: 1, loves: 1, ratings: 1 });

    // Field-specific downloads reset only clears downloads, preserving offline loves & ratings
    syncOfflineStatsEpoch({
      resetEpoch: 1,
      downloadsResetEpoch: 1765000000100,
      lovesRatingsResetEpoch: 1,
    });
    const afterDlReset = mergeStatsWithOffline(null);
    assert.equal(afterDlReset.global_downloads, 0);
    assert.equal(afterDlReset.global_loves, 2);
    assert.equal(afterDlReset.global_ratings, 2);

    // Cached server stats persist for offline merge fallback
    saveCachedServerStats({
      visits: 10,
      global_downloads: 8,
      global_loves: 4,
      global_ratings: 3,
      total_users: 2,
      resetEpoch: 1,
      mods: { '1': { downloads: 8, loves: 4, ratings: 3 } },
      logs: [],
    });
    const cachedMerged = mergeStatsWithOffline(getCachedServerStats());
    assert.equal(cachedMerged.global_downloads, 8);
    assert.equal(cachedMerged.global_loves, 6);
    assert.equal(cachedMerged.global_ratings, 5);
  } finally {
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: originalLocalStorage,
      });
    }
  }
});

test('normalizeMongoConnectionUri and stripMongoUriQueryPositions sanitize MONGODB_URL unsupported options', async () => {
  const { MongoClient } = await import('mongodb');

  const rawWithQuotesAndLegacy =
    '  "MONGODB_URL=mongodb+srv://user:pass@cluster0.example.net/enterprise_db?\nretryWrites=true&w=majority&useNewUrlParser=true&useUnifiedTopology=true&w=majority&emptyOpt="  ';
  const normalized = normalizeMongoConnectionUri(rawWithQuotesAndLegacy);
  assert.equal(
    normalized,
    'mongodb+srv://user:pass@cluster0.example.net/enterprise_db?retryWrites=true&w=majority'
  );
  assert.doesNotThrow(() => new MongoClient(normalized!));

  const rawDarkredPrefix =
    '  "DARKRED_DB_URL=darkred+srv://user:pass@cluster0.example.net/enterprise_db?retryWrites=true&w=majority"  ';
  assert.equal(
    normalizeMongoConnectionUri(rawDarkredPrefix),
    'mongodb+srv://user:pass@cluster0.example.net/enterprise_db?retryWrites=true&w=majority'
  );

  const stdAtlasUri =
    'mongodb://user:pass@cluster0-shard-00-00.abcde.mongodb.net:27017/enterprise_db?replicaSet=atlas-xyz-shard-0&authSource=admin';
  assert.equal(
    normalizeMongoConnectionUri(stdAtlasUri),
    'mongodb://user:pass@cluster0-shard-00-00.abcde.mongodb.net:27017/enterprise_db?replicaSet=atlas-xyz-shard-0&authSource=admin&tls=true'
  );

  const unknownOptsUri =
    'mongodb+srv://user:pass@cluster0.example.net/enterprise_db?retryWrites=true&w=majority&customOptA=1&customOptB=2';
  const baseNorm = normalizeMongoConnectionUri(unknownOptsUri)!;
  assert.throws(() => new MongoClient(baseNorm), /unsupported options, at position: 3, 4/);
  const stripped = stripMongoUriQueryPositions(baseNorm, [3, 4]);
  assert.equal(
    stripped,
    'mongodb+srv://user:pass@cluster0.example.net/enterprise_db?retryWrites=true&w=majority'
  );
  assert.doesNotThrow(() => new MongoClient(stripped));
});

test('applyPendingStatDeltasToStats and normalizeModStatsMap accumulate pre-DB increments additively on MongoDB totals', () => {
  const deltas = createEmptyPendingStatDeltas();
  addPendingStatDelta(deltas, 'download', '555');
  addPendingStatDelta(deltas, 'download', '555');
  addPendingStatDelta(deltas, 'love', '555');
  addPendingStatDelta(deltas, 'rating', '555');
  addPendingStatDelta(deltas, 'rating', '777');

  const merged = applyPendingStatDeltasToStats(
    {
      visits: 12,
      global_downloads: 20,
      global_loves: 8,
      global_ratings: 5,
      total_users: 3,
      mods: normalizeModStatsMap({
        '555': { downloads: 20 },
      }),
      logs: [],
    },
    deltas
  );

  assert.equal(merged.global_downloads, 22);
  assert.equal(merged.global_loves, 9);
  assert.equal(merged.global_ratings, 7);
  assert.deepEqual(merged.mods['555'], { downloads: 22, loves: 1, ratings: 1 });
  assert.deepEqual(merged.mods['777'], { downloads: 0, loves: 0, ratings: 1 });
});


