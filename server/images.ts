import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AppConfig } from './config.js';
import { AppDatabase, EmbyServerRow } from './db.js';
import { decryptSecret, sha256Hex } from './crypto.js';
import { downloadEmbyImage } from './emby.js';
import { extFromContentType, fetchTmdbMetadata } from './tmdb.js';
import { logger } from './logger.js';

export interface ImageSourceRef {
  serverId: number;
  embyItemId: string;
  imageType: 'Primary' | 'Backdrop';
  maxWidth: number;
  cacheKey: string;
  fallbackItemId?: string;
  fallbackType?: 'Primary' | 'Backdrop';
  tmdbType?: 'movie' | 'tv';
  tmdbId?: string;
}

const inflightImageLoads = new Map<string, Promise<string | null>>();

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

async function resolveFromSource(
  database: AppDatabase,
  config: AppConfig,
  source: ImageSourceRef,
  kind: 'poster' | 'backdrop',
): Promise<string | null> {
  const server = database.db
    .prepare('SELECT * FROM emby_servers WHERE id = ?')
    .get(source.serverId) as unknown as EmbyServerRow | undefined;

  if (server) {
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
    } catch (err) {
      logger.warn('images', `从 Emby 拉取图片失败 (${source.embyItemId})`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Fallback to TMDB ONLY when Emby did not return an image and TMDB_API_KEY is configured
  if (config.tmdbApiKeyEnv && source.tmdbType && source.tmdbId) {
    try {
      const tmdb = await fetchTmdbMetadata(
        config.tmdbApiKeyEnv,
        source.tmdbType,
        source.tmdbId,
        config.posterDir,
        { needPoster: kind === 'poster', needBackdrop: kind === 'backdrop' },
      );
      const file = kind === 'poster' ? tmdb?.posterFile : tmdb?.backdropFile;
      if (file) return file;
    } catch (err) {
      logger.warn('images', `TMDB 兜底图片失败 (${source.tmdbType}:${source.tmdbId})`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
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
    .prepare(
      'SELECT poster_path, backdrop_path, poster_source_json, backdrop_source_json FROM media_items WHERE id = ?',
    )
    .get(mediaId) as
    | {
        poster_path: string | null;
        backdrop_path: string | null;
        poster_source_json: string | null;
        backdrop_source_json: string | null;
      }
    | undefined;

  if (!row) return null;

  const existingPath = kind === 'poster' ? row.poster_path : row.backdrop_path;
  if (existingPath && fs.existsSync(path.join(config.posterDir, existingPath))) {
    return existingPath;
  }

  const sourceJson = kind === 'poster' ? row.poster_source_json : row.backdrop_source_json;
  if (!sourceJson) return null;

  let source: ImageSourceRef;
  try {
    source = JSON.parse(sourceJson) as ImageSourceRef;
  } catch {
    return null;
  }

  const inflightKey = `media:${mediaId}:${kind}`;
  const existingPromise = inflightImageLoads.get(inflightKey);
  if (existingPromise) return existingPromise;

  const task = resolveFromSource(database, config, source, kind)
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
    .prepare('SELECT poster_path, poster_source_json FROM latest_items WHERE id = ?')
    .get(latestId) as { poster_path: string | null; poster_source_json: string | null } | undefined;

  if (!row) return null;

  if (row.poster_path && fs.existsSync(path.join(config.posterDir, row.poster_path))) {
    return row.poster_path;
  }
  if (!row.poster_source_json) return null;

  let source: ImageSourceRef;
  try {
    source = JSON.parse(row.poster_source_json) as ImageSourceRef;
  } catch {
    return null;
  }

  const inflightKey = `latest:${latestId}`;
  const existingPromise = inflightImageLoads.get(inflightKey);
  if (existingPromise) return existingPromise;

  const task = resolveFromSource(database, config, source, 'poster')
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
