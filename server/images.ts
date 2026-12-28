import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AppConfig } from './config.js';
import { AppDatabase, EmbyServerRow } from './db.js';
import { decryptSecret, encryptSecret, sha256Hex } from './crypto.js';
import { downloadEmbyImage } from './emby.js';
import { downloadTmdbImage, extFromContentType, resolveTmdbId } from './tmdb.js';
import { logger } from './logger.js';

export type ImageSourcePriority = 'tmdb_first' | 'emby_first';

export interface ImageSourceRef {
  serverId: number;
  embyItemId: string;
  imageType: 'Primary' | 'Backdrop';
  maxWidth: number;
  cacheKey: string;
  fallbackItemId?: string;
  fallbackType?: 'Primary' | 'Backdrop';
  secondaryFallbackItemId?: string;
  secondaryFallbackType?: 'Primary' | 'Backdrop';
  tmdbType?: 'movie' | 'tv';
  tmdbId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
}

interface MediaLookupMeta {
  mediaId?: number;
  tmdbType?: 'movie' | 'tv';
  tmdbId?: string | null;
  imdbId?: string | null;
  tvdbId?: string | null;
  title?: string | null;
  year?: number | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
}

export const DEFAULT_IMAGE_CACHE_TTL_DAYS = 7;
export const DEFAULT_IMAGE_CACHE_MAX_MB = 200;
const TOUCH_THROTTLE_MS = 60 * 60 * 1000; // Refresh mtime at most once per hour per file
const IMAGE_FILE_RE = /\.(jpg|jpeg|png|webp|gif)$/i;

export interface ImageCacheStats {
  fileCount: number;
  totalBytes: number;
  ttlDays: number;
  maxMb: number;
  lastCleanupAt: string | null;
}

export interface ImageCacheCleanupResult {
  deletedCount: number;
  deletedBytes: number;
  remainingCount: number;
  remainingBytes: number;
}

const inflightImageLoads = new Map<string, Promise<string | null>>();
let activeCleanupPromise: Promise<ImageCacheCleanupResult> | null = null;

export function getImageCacheEpoch(database: AppDatabase): string {
  return database.getSetting('image_cache_epoch') || '0';
}

export function bumpImageCacheEpoch(database: AppDatabase): string {
  const next = String(Date.now());
  database.setSetting('image_cache_epoch', next);
  return next;
}

export function getTmdbApiKey(
  database: AppDatabase,
  config: AppConfig,
): { apiKey: string; source: 'db' | 'env' | 'none' } {
  const enc = database.getSetting('tmdb_api_key_enc');
  if (enc) {
    try {
      const decrypted = decryptSecret(enc, config.appSecret).trim();
      if (decrypted) {
        return { apiKey: decrypted, source: 'db' };
      }
    } catch {
      // Ignore corrupted encrypted setting and fall back to env
    }
  }
  const envKey = config.tmdbApiKeyEnv?.trim() || '';
  if (envKey) {
    return { apiKey: envKey, source: 'env' };
  }
  return { apiKey: '', source: 'none' };
}

export function setTmdbApiKey(
  database: AppDatabase,
  config: AppConfig,
  apiKey: string | null,
): void {
  const trimmed = (apiKey || '').trim();
  if (!trimmed) {
    database.deleteSetting('tmdb_api_key_enc');
  } else {
    database.setSetting('tmdb_api_key_enc', encryptSecret(trimmed, config.appSecret));
  }
  bumpImageCacheEpoch(database);
}

export function getImageSourcePriority(database: AppDatabase): ImageSourcePriority {
  const raw = database.getSetting('image_source_priority');
  if (raw === 'emby_first' || raw === 'tmdb_first') return raw;
  return 'tmdb_first';
}

export function setImageSourcePriority(
  database: AppDatabase,
  priority: ImageSourcePriority,
): ImageSourcePriority {
  const normalized: ImageSourcePriority = priority === 'emby_first' ? 'emby_first' : 'tmdb_first';
  database.setSetting('image_source_priority', normalized);
  bumpImageCacheEpoch(database);
  return normalized;
}

export function getImageCacheTtlDays(database: AppDatabase): number {
  const raw = database.getSetting('image_cache_ttl_days');
  if (raw !== null) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 1) return Math.min(365, Math.round(n));
  }
  return DEFAULT_IMAGE_CACHE_TTL_DAYS;
}

export function setImageCacheTtlDays(database: AppDatabase, days: number): number {
  const clamped = Math.min(365, Math.max(1, Math.round(days)));
  database.setSetting('image_cache_ttl_days', String(clamped));
  return clamped;
}

export function getImageCacheMaxMb(database: AppDatabase): number {
  const raw = database.getSetting('image_cache_max_mb');
  if (raw !== null) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 20) return Math.min(5000, Math.round(n));
  }
  return DEFAULT_IMAGE_CACHE_MAX_MB;
}

export function getImageCacheLastCleanupAt(database: AppDatabase): string | null {
  return database.getSetting('image_cache_last_cleanup_at');
}

export function touchCachedImage(posterDir: string, filename: string): void {
  const fullPath = path.join(posterDir, filename);
  void fsp
    .stat(fullPath)
    .then((st) => {
      const nowMs = Date.now();
      if (nowMs - st.mtimeMs >= TOUCH_THROTTLE_MS) {
        const now = new Date(nowMs);
        return fsp.utimes(fullPath, now, now);
      }
      return undefined;
    })
    .catch(() => undefined);
}

interface CachedFileEntry {
  name: string;
  fullPath: string;
  size: number;
  mtimeMs: number;
}

async function listCachedImages(posterDir: string): Promise<CachedFileEntry[]> {
  if (!fs.existsSync(posterDir)) return [];
  const names = await fsp.readdir(posterDir).catch(() => [] as string[]);
  const entries: CachedFileEntry[] = [];
  for (const name of names) {
    if (!IMAGE_FILE_RE.test(name)) continue;
    const fullPath = path.join(posterDir, name);
    try {
      const st = await fsp.stat(fullPath);
      if (st.isFile()) {
        entries.push({ name, fullPath, size: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Ignore files deleted concurrently
    }
  }
  return entries;
}

export async function getImageCacheStats(
  database: AppDatabase,
  config: AppConfig,
): Promise<ImageCacheStats> {
  const entries = await listCachedImages(config.posterDir);
  let totalBytes = 0;
  for (const entry of entries) {
    totalBytes += entry.size;
  }
  return {
    fileCount: entries.length,
    totalBytes,
    ttlDays: getImageCacheTtlDays(database),
    maxMb: getImageCacheMaxMb(database),
    lastCleanupAt: getImageCacheLastCleanupAt(database),
  };
}

export async function cleanupImageCache(
  database: AppDatabase,
  config: AppConfig,
  options?: { forceAll?: boolean; nowMs?: number },
): Promise<ImageCacheCleanupResult> {
  if (activeCleanupPromise) {
    return activeCleanupPromise;
  }

  const run = async (): Promise<ImageCacheCleanupResult> => {
    const forceAll = Boolean(options?.forceAll);
    const nowMs = options?.nowMs ?? Date.now();
    const ttlDays = getImageCacheTtlDays(database);
    const maxBytes = getImageCacheMaxMb(database) * 1024 * 1024;
    const cutoffMs = nowMs - ttlDays * 86_400_000;

    const entries = await listCachedImages(config.posterDir);
    const toDelete: CachedFileEntry[] = [];
    const remaining: CachedFileEntry[] = [];

    if (forceAll) {
      toDelete.push(...entries);
    } else {
      for (const entry of entries) {
        if (entry.mtimeMs < cutoffMs) {
          toDelete.push(entry);
        } else {
          remaining.push(entry);
        }
      }

      // Enforce total disk size cap by evicting least-recently-used files first
      let remainingBytes = remaining.reduce((sum, e) => sum + e.size, 0);
      if (remainingBytes > maxBytes) {
        remaining.sort((a, b) => a.mtimeMs - b.mtimeMs);
        const kept: CachedFileEntry[] = [];
        for (const entry of remaining) {
          if (remainingBytes > maxBytes) {
            toDelete.push(entry);
            remainingBytes -= entry.size;
          } else {
            kept.push(entry);
          }
        }
        remaining.length = 0;
        remaining.push(...kept);
      }
    }

    let deletedCount = 0;
    let deletedBytes = 0;
    const deletedNames: string[] = [];

    for (const entry of toDelete) {
      try {
        await fsp.unlink(entry.fullPath);
        deletedCount++;
        deletedBytes += entry.size;
        deletedNames.push(entry.name);
      } catch {
        // Already removed or inaccessible
      }
    }

    // Clear stale cached filenames in DB (source_json & tmdb_id stay intact so images auto-refetch when visited)
    if (forceAll) {
      database.db.exec('BEGIN');
      try {
        database.db.prepare('UPDATE media_items SET poster_path = NULL, backdrop_path = NULL').run();
        database.db.prepare('UPDATE latest_items SET poster_path = NULL').run();
        database.db.exec('COMMIT');
      } catch (err) {
        database.db.exec('ROLLBACK');
        throw err;
      }
      bumpImageCacheEpoch(database);
    } else if (deletedNames.length > 0) {
      const clearMediaPoster = database.db.prepare(
        'UPDATE media_items SET poster_path = NULL WHERE poster_path = ?',
      );
      const clearMediaBackdrop = database.db.prepare(
        'UPDATE media_items SET backdrop_path = NULL WHERE backdrop_path = ?',
      );
      const clearLatestPoster = database.db.prepare(
        'UPDATE latest_items SET poster_path = NULL WHERE poster_path = ?',
      );
      database.db.exec('BEGIN');
      try {
        for (const name of deletedNames) {
          clearMediaPoster.run(name);
          clearMediaBackdrop.run(name);
          clearLatestPoster.run(name);
        }
        database.db.exec('COMMIT');
      } catch (err) {
        database.db.exec('ROLLBACK');
        throw err;
      }
    }

    const remainingBytesFinal = remaining.reduce((sum, e) => sum + e.size, 0);
    database.setSetting('image_cache_last_cleanup_at', new Date(nowMs).toISOString());

    if (deletedCount > 0 || forceAll) {
      logger.info('images', forceAll ? '管理员已手动清空图片缓存' : '图片缓存自动清理完成', {
        deletedCount,
        deletedMb: Math.round((deletedBytes / (1024 * 1024)) * 100) / 100,
        remainingCount: remaining.length,
        remainingMb: Math.round((remainingBytesFinal / (1024 * 1024)) * 100) / 100,
        ttlDays,
      });
    }

    return {
      deletedCount,
      deletedBytes,
      remainingCount: remaining.length,
      remainingBytes: remainingBytesFinal,
    };
  };

  activeCleanupPromise = run().finally(() => {
    activeCleanupPromise = null;
  });
  return activeCleanupPromise;
}

async function writePosterAsync(
  posterDir: string,
  cacheKey: string,
  buffer: Buffer,
  contentType: string,
): Promise<string> {
  const hash = sha256Hex(cacheKey).slice(0, 24);
  const ext = extFromContentType(contentType);
  const filename = `${hash}${ext}`;
  const fullPath = path.join(posterDir, filename);
  if (!fs.existsSync(fullPath)) {
    await fsp.writeFile(fullPath, buffer);
  }
  return filename;
}

async function tryFetchFromEmby(
  database: AppDatabase,
  config: AppConfig,
  source: ImageSourceRef | null,
): Promise<string | null> {
  if (!source) return null;
  const server = database.db
    .prepare('SELECT * FROM emby_servers WHERE id = ?')
    .get(source.serverId) as unknown as EmbyServerRow | undefined;

  if (!server) return null;

  try {
    const token = decryptSecret(server.token_enc, config.appSecret);
    const primary = await downloadEmbyImage(
      server.base_url,
      token,
      source.embyItemId,
      source.imageType,
      source.maxWidth,
    );
    if (primary) {
      return await writePosterAsync(config.posterDir, source.cacheKey, primary.buffer, primary.contentType);
    }

    if (source.fallbackItemId && source.fallbackType) {
      const fb = await downloadEmbyImage(
        server.base_url,
        token,
        source.fallbackItemId,
        source.fallbackType,
        source.maxWidth,
      );
      if (fb) {
        return await writePosterAsync(
          config.posterDir,
          `${source.cacheKey}:fb`,
          fb.buffer,
          fb.contentType,
        );
      }
    }

    if (source.secondaryFallbackItemId && source.secondaryFallbackType) {
      const fb2 = await downloadEmbyImage(
        server.base_url,
        token,
        source.secondaryFallbackItemId,
        source.secondaryFallbackType,
        source.maxWidth,
      );
      if (fb2) {
        return await writePosterAsync(
          config.posterDir,
          `${source.cacheKey}:fb2`,
          fb2.buffer,
          fb2.contentType,
        );
      }
    }
  } catch (err) {
    logger.warn('images', `从 Emby 拉取图片失败 (${source.embyItemId})`, {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return null;
}

async function tryFetchFromTmdb(
  database: AppDatabase,
  config: AppConfig,
  tmdbApiKey: string,
  source: ImageSourceRef | null,
  kind: 'poster' | 'backdrop',
  meta: MediaLookupMeta | undefined,
  allowPosterForBackdrop: boolean,
): Promise<string | null> {
  if (!tmdbApiKey) return null;

  const tmdbType = meta?.tmdbType || source?.tmdbType;
  if (!tmdbType) return null;

  let tmdbId = (meta?.tmdbId || source?.tmdbId || '').trim() || null;
  if (!tmdbId && meta) {
    try {
      tmdbId = await resolveTmdbId(tmdbApiKey, tmdbType, {
        imdbId: meta.imdbId,
        tvdbId: meta.tvdbId,
        title: meta.title,
        year: meta.year,
      });
      if (tmdbId && meta.mediaId) {
        database.db
          .prepare('UPDATE media_items SET tmdb_id = COALESCE(tmdb_id, ?) WHERE id = ?')
          .run(tmdbId, meta.mediaId);
      }
    } catch (err) {
      logger.warn('images', `TMDB ID 自动匹配失败 (${meta.title || ''})`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (!tmdbId) return null;

  try {
    const img = await downloadTmdbImage(tmdbApiKey, {
      mediaType: tmdbType,
      tmdbId,
      kind,
      seasonNumber: meta?.seasonNumber ?? source?.seasonNumber ?? null,
      episodeNumber: meta?.episodeNumber ?? source?.episodeNumber ?? null,
      allowPosterForBackdrop,
    });
    if (img) {
      return await writePosterAsync(config.posterDir, img.cacheKey, img.buffer, img.contentType);
    }
  } catch (err) {
    logger.warn('images', `从 TMDB 拉取图片失败 (${tmdbType}:${tmdbId})`, {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return null;
}

async function resolveFromSource(
  database: AppDatabase,
  config: AppConfig,
  source: ImageSourceRef | null,
  kind: 'poster' | 'backdrop',
  meta?: MediaLookupMeta,
): Promise<string | null> {
  const { apiKey: tmdbApiKey } = getTmdbApiKey(database, config);
  const priority = getImageSourcePriority(database);

  if (tmdbApiKey && priority === 'tmdb_first') {
    // Prefer TMDB (episode still / backdrop / poster), fall back to Emby if TMDB lacks that image,
    // and finally fall back to TMDB poster as last resort for backdrop cards.
    const tmdbPrimary = await tryFetchFromTmdb(database, config, tmdbApiKey, source, kind, meta, false);
    if (tmdbPrimary) return tmdbPrimary;

    const embyImg = await tryFetchFromEmby(database, config, source);
    if (embyImg) return embyImg;

    if (kind === 'backdrop') {
      const tmdbPosterFallback = await tryFetchFromTmdb(database, config, tmdbApiKey, source, kind, meta, true);
      if (tmdbPosterFallback) return tmdbPosterFallback;
    }
    return null;
  }

  // Emby first (default when TMDB key is not configured, or when admin explicitly selects emby_first)
  const embyImg = await tryFetchFromEmby(database, config, source);
  if (embyImg) return embyImg;

  if (tmdbApiKey) {
    const tmdbFallback = await tryFetchFromTmdb(database, config, tmdbApiKey, source, kind, meta, true);
    if (tmdbFallback) return tmdbFallback;
  }

  return null;
}

export async function ensureMediaImage(
  database: AppDatabase,
  config: AppConfig,
  mediaId: number,
  kind: 'poster' | 'backdrop',
): Promise<string | null> {
  const row = database.db
    .prepare(`
      SELECT poster_path, backdrop_path, poster_source_json, backdrop_source_json,
             media_type, title, series_title, season_number, episode_number,
             year, tmdb_id, imdb_id, tvdb_id
      FROM media_items
      WHERE id = ?
    `)
    .get(mediaId) as
    | {
        poster_path: string | null;
        backdrop_path: string | null;
        poster_source_json: string | null;
        backdrop_source_json: string | null;
        media_type: 'movie' | 'episode';
        title: string;
        series_title: string | null;
        season_number: number | null;
        episode_number: number | null;
        year: number | null;
        tmdb_id: string | null;
        imdb_id: string | null;
        tvdb_id: string | null;
      }
    | undefined;

  if (!row) return null;

  const existingPath = kind === 'poster' ? row.poster_path : row.backdrop_path;
  if (existingPath && fs.existsSync(path.join(config.posterDir, existingPath))) {
    touchCachedImage(config.posterDir, existingPath);
    return existingPath;
  }

  const sourceJson = kind === 'poster' ? row.poster_source_json : row.backdrop_source_json;
  let source: ImageSourceRef | null = null;
  if (sourceJson) {
    try {
      source = JSON.parse(sourceJson) as ImageSourceRef;
    } catch {
      source = null;
    }
  }

  const meta: MediaLookupMeta = {
    mediaId,
    tmdbType: row.media_type === 'movie' ? 'movie' : 'tv',
    tmdbId: row.tmdb_id,
    imdbId: row.imdb_id,
    tvdbId: row.tvdb_id,
    title: row.media_type === 'episode' ? row.series_title || row.title : row.title,
    year: row.year,
    seasonNumber: row.season_number,
    episodeNumber: row.episode_number,
  };

  if (!source && !meta.tmdbId && !meta.imdbId && !meta.tvdbId && !meta.title) {
    return null;
  }

  const inflightKey = `media:${mediaId}:${kind}`;
  const existingPromise = inflightImageLoads.get(inflightKey);
  if (existingPromise) return existingPromise;

  const task = resolveFromSource(database, config, source, kind, meta)
    .then((filename) => {
      if (filename) {
        const col = kind === 'poster' ? 'poster_path' : 'backdrop_path';
        database.db.prepare(`UPDATE media_items SET ${col} = ? WHERE id = ?`).run(filename, mediaId);
      }
      return filename;
    })
    .finally(() => {
      inflightImageLoads.delete(inflightKey);
    });

  inflightImageLoads.set(inflightKey, task);
  return task;
}

export async function ensureLatestItemPoster(
  database: AppDatabase,
  config: AppConfig,
  latestId: number,
): Promise<string | null> {
  const row = database.db
    .prepare('SELECT media_type, title, year, poster_path, poster_source_json FROM latest_items WHERE id = ?')
    .get(latestId) as
    | {
        media_type: 'movie' | 'series' | 'episode';
        title: string;
        year: number | null;
        poster_path: string | null;
        poster_source_json: string | null;
      }
    | undefined;

  if (!row) return null;

  if (row.poster_path && fs.existsSync(path.join(config.posterDir, row.poster_path))) {
    touchCachedImage(config.posterDir, row.poster_path);
    return row.poster_path;
  }

  let source: ImageSourceRef | null = null;
  if (row.poster_source_json) {
    try {
      source = JSON.parse(row.poster_source_json) as ImageSourceRef;
    } catch {
      source = null;
    }
  }

  const meta: MediaLookupMeta = {
    tmdbType: row.media_type === 'movie' ? 'movie' : 'tv',
    tmdbId: source?.tmdbId || null,
    title: row.title,
    year: row.year,
  };

  if (!source && !meta.title) return null;

  const inflightKey = `latest:${latestId}`;
  const existingPromise = inflightImageLoads.get(inflightKey);
  if (existingPromise) return existingPromise;

  const task = resolveFromSource(database, config, source, 'poster', meta)
    .then((filename) => {
      if (filename) {
        database.db.prepare('UPDATE latest_items SET poster_path = ? WHERE id = ?').run(filename, latestId);
      }
      return filename;
    })
    .finally(() => {
      inflightImageLoads.delete(inflightKey);
    });

  inflightImageLoads.set(inflightKey, task);
  return task;
}
