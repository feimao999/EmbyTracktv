import { AppConfig } from './config.js';
import { AppDatabase, EmbyLibraryRow, EmbyServerRow, MediaItemRow } from './db.js';
import { decryptSecret } from './crypto.js';
import {
  EmbyItem,
  getEmbyUserViews,
  getGlobalNextUp,
  getGlobalResumeItems,
  getLatestItemsInLibrary,
  getLibrarySeriesMap,
  getNextUpInLibrary,
  getPlayedItemsInLibrary,
  getResumeItemsInLibrary,
} from './emby.js';
import { ImageSourceRef } from './images.js';
import { logger } from './logger.js';

const IGNORED_COLLECTION_TYPES = new Set([
  'music',
  'photos',
  'books',
  'livetv',
  'playlists',
  'musicvideos',
  'trailers',
  'audiobooks',
]);

const activeSyncPromises = new Map<number, Promise<SyncResult>>();

export function getSyncingServerIds(): number[] {
  return Array.from(activeSyncPromises.keys());
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\-_:：,，.。!！?？'"“”‘’()（）\[\]【】]/g, '')
    .trim();
}

function getProviderId(ids: Record<string, string> | undefined, ...keys: string[]): string | null {
  if (!ids) return null;
  const lowerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(ids)) {
    if (v && String(v).trim()) {
      lowerMap.set(k.toLowerCase(), String(v).trim());
    }
  }
  for (const key of keys) {
    const found = lowerMap.get(key.toLowerCase());
    if (found) return found;
  }
  return null;
}

export function buildCanonicalIdentity(
  item: EmbyItem,
  seriesItem?: EmbyItem,
): {
  mediaType: 'movie' | 'episode';
  canonicalKey: string;
  seriesCanonicalKey: string | null;
  tmdbId: string | null;
  imdbId: string | null;
  tvdbId: string | null;
  title: string;
  seriesTitle: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  year: number | null;
  runtimeMinutes: number;
  genres: string[];
  overview: string | null;
} {
  const isEpisode = item.Type === 'Episode';
  const runtimeMinutes = item.RunTimeTicks
    ? Math.max(0, Math.round(item.RunTimeTicks / 10_000_000 / 60))
    : 0;

  if (!isEpisode) {
    const tmdbId = getProviderId(item.ProviderIds, 'tmdb', 'themoviedb');
    const imdbId = getProviderId(item.ProviderIds, 'imdb');
    const tvdbId = getProviderId(item.ProviderIds, 'tvdb');
    const year = item.ProductionYear || null;

    let canonicalKey: string;
    if (tmdbId) {
      canonicalKey = `movie:tmdb:${tmdbId}`;
    } else if (imdbId) {
      canonicalKey = `movie:imdb:${imdbId.toLowerCase()}`;
    } else {
      canonicalKey = `movie:title:${normalizeTitleKey(item.Name)}:${year ?? '0'}`;
    }

    return {
      mediaType: 'movie',
      canonicalKey,
      seriesCanonicalKey: null,
      tmdbId,
      imdbId,
      tvdbId,
      title: item.Name || '未命名影片',
      seriesTitle: null,
      seasonNumber: null,
      episodeNumber: null,
      year,
      runtimeMinutes,
      genres: item.Genres || [],
      overview: item.Overview || null,
    };
  }

  const seriesTitle = seriesItem?.Name || item.SeriesName || '未命名剧集';
  const seriesTmdb = getProviderId(seriesItem?.ProviderIds, 'tmdb', 'themoviedb');
  const seriesTvdb = getProviderId(seriesItem?.ProviderIds, 'tvdb');
  const seriesImdb = getProviderId(seriesItem?.ProviderIds, 'imdb');
  const seriesYear = seriesItem?.ProductionYear || item.ProductionYear || null;

  let seriesCanonicalKey: string;
  if (seriesTmdb) {
    seriesCanonicalKey = `series:tmdb:${seriesTmdb}`;
  } else if (seriesTvdb) {
    seriesCanonicalKey = `series:tvdb:${seriesTvdb}`;
  } else if (seriesImdb) {
    seriesCanonicalKey = `series:imdb:${seriesImdb.toLowerCase()}`;
  } else {
    seriesCanonicalKey = `series:title:${normalizeTitleKey(seriesTitle)}:${seriesYear ?? '0'}`;
  }

  const seasonNumber = item.ParentIndexNumber ?? 0;
  const episodeNumber = item.IndexNumber ?? 0;
  const canonicalKey = `${seriesCanonicalKey}:s${seasonNumber}:e${episodeNumber}`;

  return {
    mediaType: 'episode',
    canonicalKey,
    seriesCanonicalKey,
    tmdbId: seriesTmdb || getProviderId(item.ProviderIds, 'tmdb', 'themoviedb'),
    imdbId: seriesImdb || getProviderId(item.ProviderIds, 'imdb'),
    tvdbId: seriesTvdb || getProviderId(item.ProviderIds, 'tvdb'),
    title: item.Name || `第 ${episodeNumber} 集`,
    seriesTitle,
    seasonNumber,
    episodeNumber,
    year: seriesYear,
    runtimeMinutes,
    genres: (seriesItem?.Genres && seriesItem.Genres.length > 0 ? seriesItem.Genres : item.Genres) || [],
    overview: item.Overview || seriesItem?.Overview || null,
  };
}

function buildLatestCanonicalKey(item: EmbyItem): string {
  const isSeries = item.Type === 'Series';
  const prefix = isSeries ? 'series' : 'movie';
  const tmdb = getProviderId(item.ProviderIds, 'tmdb', 'themoviedb');
  const imdb = getProviderId(item.ProviderIds, 'imdb');
  const tvdb = getProviderId(item.ProviderIds, 'tvdb');
  if (tmdb) return `${prefix}:tmdb:${tmdb}`;
  if (tvdb) return `${prefix}:tvdb:${tvdb}`;
  if (imdb) return `${prefix}:imdb:${imdb.toLowerCase()}`;
  return `${prefix}:title:${normalizeTitleKey(item.Name || '')}:${item.ProductionYear ?? '0'}`;
}

function parseIsoTimeMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

function normalizeIsoDate(iso: string | null | undefined): string | null {
  const ms = parseIsoTimeMs(iso);
  if (ms === null) return null;
  return new Date(ms).toISOString();
}

export async function refreshServerLibraries(
  database: AppDatabase,
  config: AppConfig,
  server: EmbyServerRow,
): Promise<EmbyLibraryRow[]> {
  const token = decryptSecret(server.token_enc, config.appSecret);
  const views = await getEmbyUserViews(server.base_url, token, server.emby_user_id);

  const upsert = database.db.prepare(`
    INSERT INTO emby_libraries (server_id, emby_library_id, name, collection_type, sync_enabled, is_visible)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(server_id, emby_library_id) DO UPDATE SET
      name = excluded.name,
      collection_type = excluded.collection_type
  `);

  database.db.exec('BEGIN');
  try {
    for (const v of views) {
      const colType = (v.CollectionType || 'unknown').toLowerCase();
      const shouldSyncDefault = IGNORED_COLLECTION_TYPES.has(colType) ? 0 : 1;
      upsert.run(server.id, v.Id, v.Name, colType, shouldSyncDefault, shouldSyncDefault);
    }
    database.db.exec('COMMIT');
  } catch (err) {
    database.db.exec('ROLLBACK');
    throw err;
  }

  return database.db
    .prepare('SELECT * FROM emby_libraries WHERE server_id = ? ORDER BY id ASC')
    .all(server.id) as unknown as EmbyLibraryRow[];
}

export interface SyncResult {
  serverId: number;
  serverName: string;
  librariesSynced: number;
  eventsAdded: number;
  upNextCount: number;
  latestCount: number;
  durationMs: number;
  error?: string;
}

export async function syncEmbyServer(
  database: AppDatabase,
  config: AppConfig,
  serverId: number,
  options: { fullScan?: boolean } = {},
): Promise<SyncResult> {
  const existingPromise = activeSyncPromises.get(serverId);
  if (existingPromise) {
    return existingPromise;
  }

  const promise = runSyncEmbyServer(database, config, serverId, options).finally(() => {
    activeSyncPromises.delete(serverId);
  });
  activeSyncPromises.set(serverId, promise);
  return promise;
}

async function runSyncEmbyServer(
  database: AppDatabase,
  config: AppConfig,
  serverId: number,
  options: { fullScan?: boolean } = {},
): Promise<SyncResult> {
  const startedAt = Date.now();
  const server = database.db
    .prepare('SELECT * FROM emby_servers WHERE id = ?')
    .get(serverId) as unknown as EmbyServerRow | undefined;

  if (!server) {
    throw new Error('Emby 服务器不存在');
  }

  const isInitialSync = server.initial_sync_done === 0;
  const fullScan = isInitialSync || Boolean(options.fullScan);
  logger.info('sync', `开始同步 Emby 服务器: ${server.name} (#${server.id})`, {
    mode: fullScan ? 'full' : 'incremental',
    baseUrl: server.base_url,
  });

  try {
    const token = decryptSecret(server.token_enc, config.appSecret);
    const libraries = await refreshServerLibraries(database, config, server);
    const enabledLibraries = libraries.filter((l) => l.sync_enabled === 1);

    // Fetch authoritative global Resume & NextUp order from Emby ONCE (exact nas-tools-new order!)
    const [globalResume, globalNextUp] = await Promise.all([
      getGlobalResumeItems(server.base_url, token, server.emby_user_id, 40).catch((err) => {
        logger.warn('sync', `获取全局 Resume 失败 (${server.name})`, {
          error: err instanceof Error ? err.message : String(err),
        });
        return [] as EmbyItem[];
      }),
      getGlobalNextUp(server.base_url, token, server.emby_user_id, 40).catch((err) => {
        logger.warn('sync', `获取全局 NextUp 失败 (${server.name})`, {
          error: err instanceof Error ? err.message : String(err),
        });
        return [] as EmbyItem[];
      }),
    ]);

    const globalResumeRank = new Map<string, number>();
    globalResume.forEach((it, idx) => globalResumeRank.set(it.Id, idx));
    const globalNextUpRank = new Map<string, number>();
    globalNextUp.forEach((it, idx) => globalNextUpRank.set(it.Id, idx));

    let eventsAdded = 0;
    let upNextCount = 0;
    let latestCount = 0;

    // Lightweight synchronous upsert (ZERO blocking network image downloads!)
    const upsertMedia = (item: EmbyItem, seriesItem?: EmbyItem): MediaItemRow => {
      const iden = buildCanonicalIdentity(item, seriesItem);
      const existing = database.db
        .prepare('SELECT * FROM media_items WHERE canonical_key = ?')
        .get(iden.canonicalKey) as unknown as MediaItemRow | undefined;

      const posterTargetId =
        iden.mediaType === 'episode' && (seriesItem?.Id || item.SeriesId)
          ? seriesItem?.Id || item.SeriesId!
          : item.Id;
      const effectiveTmdbId = iden.tmdbId || existing?.tmdb_id || undefined;
      const seriesTargetId = seriesItem?.Id || item.SeriesId || undefined;

      const posterSource: ImageSourceRef = {
        serverId: server.id,
        embyItemId: posterTargetId,
        imageType: 'Primary',
        maxWidth: 360,
        cacheKey: `emby:poster:${server.id}:${posterTargetId}:${iden.seriesCanonicalKey || iden.canonicalKey}`,
        tmdbType: iden.mediaType === 'movie' ? 'movie' : 'tv',
        tmdbId: effectiveTmdbId,
      };

      const backdropSource: ImageSourceRef =
        iden.mediaType === 'episode'
          ? {
              serverId: server.id,
              embyItemId: item.Id,
              imageType: 'Primary',
              maxWidth: 640,
              cacheKey: `emby:still:${server.id}:${item.Id}:${iden.canonicalKey}`,
              fallbackItemId: seriesTargetId,
              fallbackType: 'Backdrop',
              secondaryFallbackItemId: seriesTargetId,
              secondaryFallbackType: 'Primary',
              tmdbType: 'tv',
              tmdbId: effectiveTmdbId,
              seasonNumber: iden.seasonNumber ?? undefined,
              episodeNumber: iden.episodeNumber ?? undefined,
            }
          : {
              serverId: server.id,
              embyItemId: item.Id,
              imageType: 'Backdrop',
              maxWidth: 640,
              cacheKey: `emby:backdrop:${server.id}:${item.Id}:${iden.canonicalKey}`,
              fallbackItemId: item.Id,
              fallbackType: 'Primary',
              tmdbType: 'movie',
              tmdbId: effectiveTmdbId,
            };

      const genresJson = JSON.stringify(
        iden.genres.length > 0 ? iden.genres : existing ? JSON.parse(existing.genres_json || '[]') : [],
      );
      const runtime = iden.runtimeMinutes > 0 ? iden.runtimeMinutes : existing?.runtime_minutes || 0;
      const posterSourceJson = JSON.stringify(posterSource);
      const backdropSourceJson = JSON.stringify(backdropSource);

      if (existing) {
        database.db
          .prepare(`
            UPDATE media_items
            SET title = ?, series_title = ?, season_number = ?, episode_number = ?,
                year = COALESCE(?, year), runtime_minutes = ?, genres_json = ?,
                overview = COALESCE(?, overview),
                tmdb_id = COALESCE(?, tmdb_id), imdb_id = COALESCE(?, imdb_id), tvdb_id = COALESCE(?, tvdb_id),
                poster_source_json = ?,
                backdrop_source_json = ?,
                updated_at = datetime('now')
            WHERE id = ?
          `)
          .run(
            iden.title,
            iden.seriesTitle,
            iden.seasonNumber,
            iden.episodeNumber,
            iden.year,
            runtime,
            genresJson,
            iden.overview,
            iden.tmdbId,
            iden.imdbId,
            iden.tvdbId,
            posterSourceJson,
            backdropSourceJson,
            existing.id,
          );
        return database.db
          .prepare('SELECT * FROM media_items WHERE id = ?')
          .get(existing.id) as unknown as MediaItemRow;
      }

      const inserted = database.db
        .prepare(`
          INSERT INTO media_items (
            canonical_key, series_canonical_key, media_type, title, series_title,
            season_number, episode_number, year, runtime_minutes, genres_json,
            overview, tmdb_id, imdb_id, tvdb_id, poster_source_json, backdrop_source_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          iden.canonicalKey,
          iden.seriesCanonicalKey,
          iden.mediaType,
          iden.title,
          iden.seriesTitle,
          iden.seasonNumber,
          iden.episodeNumber,
          iden.year,
          runtime,
          genresJson,
          iden.overview,
          iden.tmdbId,
          iden.imdbId,
          iden.tvdbId,
          posterSourceJson,
          backdropSourceJson,
        );

      return database.db
        .prepare('SELECT * FROM media_items WHERE id = ?')
        .get(Number(inserted.lastInsertRowid)) as unknown as MediaItemRow;
    };

    const insertWatchEventIfNotDup = (
      mediaItem: MediaItemRow,
      library: EmbyLibraryRow,
      watchedAtIso: string,
      dateKnown: number,
      source: string,
    ): boolean => {
      const targetMs = parseIsoTimeMs(watchedAtIso) ?? Date.now();
      if (dateKnown === 1) {
        const minIso = new Date(targetMs - 10 * 60 * 1000).toISOString();
        const maxIso = new Date(targetMs + 10 * 60 * 1000).toISOString();
        const dup = database.db
          .prepare(`
            SELECT id FROM watch_events
            WHERE user_id = ? AND media_item_id = ? AND date_known = 1
              AND watched_at >= ? AND watched_at <= ?
            LIMIT 1
          `)
          .get(server.user_id, mediaItem.id, minIso, maxIso);
        if (dup) return false;
      } else {
        const dup = database.db
          .prepare(`
            SELECT id FROM watch_events
            WHERE user_id = ? AND media_item_id = ?
            LIMIT 1
          `)
          .get(server.user_id, mediaItem.id);
        if (dup) return false;
      }

      database.db
        .prepare(`
          INSERT INTO watch_events (
            user_id, media_item_id, server_id, server_name, library_db_id, library_name,
            watched_at, date_known, runtime_minutes, source
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          server.user_id,
          mediaItem.id,
          server.id,
          server.name,
          library.id,
          library.name,
          watchedAtIso,
          dateKnown,
          mediaItem.runtime_minutes,
          source,
        );
      return true;
    };

    // Clean stale rows for disabled libraries
    database.db
      .prepare(`
        DELETE FROM up_next_items
        WHERE server_id = ? AND library_db_id NOT IN (
          SELECT id FROM emby_libraries WHERE server_id = ? AND sync_enabled = 1
        )
      `)
      .run(server.id, server.id);

    database.db
      .prepare(`
        DELETE FROM latest_items
        WHERE server_id = ? AND library_db_id NOT IN (
          SELECT id FROM emby_libraries WHERE server_id = ? AND sync_enabled = 1
        )
      `)
      .run(server.id, server.id);

    for (const library of enabledLibraries) {
      const [seriesMap, playedItems, resumeItems, nextUpItems, latestItems] = await Promise.all([
        getLibrarySeriesMap(server.base_url, token, server.emby_user_id, library.emby_library_id).catch(
          () => new Map<string, EmbyItem>(),
        ),
        getPlayedItemsInLibrary(
          server.base_url,
          token,
          server.emby_user_id,
          library.emby_library_id,
          fullScan ? undefined : 80,
        ),
        getResumeItemsInLibrary(server.base_url, token, server.emby_user_id, library.emby_library_id).catch(
          () => [] as EmbyItem[],
        ),
        getNextUpInLibrary(server.base_url, token, server.emby_user_id, library.emby_library_id).catch(
          () => [] as EmbyItem[],
        ),
        getLatestItemsInLibrary(
          server.base_url,
          token,
          server.emby_user_id,
          library.emby_library_id,
          16,
        ).catch(() => [] as EmbyItem[]),
      ]);

      // 1. Played items processed in batches of 50 with event-loop yield (never blocks /api/health!)
      const BATCH_SIZE = 50;
      for (let i = 0; i < playedItems.length; i += BATCH_SIZE) {
        const slice = playedItems.slice(i, i + BATCH_SIZE);
        database.db.exec('BEGIN');
        try {
          for (const item of slice) {
            if (item.Type !== 'Movie' && item.Type !== 'Episode') continue;
            const seriesItem = item.SeriesId ? seriesMap.get(item.SeriesId) : undefined;
            const mediaItem = upsertMedia(item, seriesItem);

            const playCount = Math.max(1, item.UserData?.PlayCount ?? 1);
            const lastPlayedIso = normalizeIsoDate(item.UserData?.LastPlayedDate);
            const lastPlayedMs = parseIsoTimeMs(lastPlayedIso);

            const prevByItemId = database.db
              .prepare('SELECT emby_item_id, is_played, play_count, last_played_date FROM server_item_states WHERE server_id = ? AND emby_item_id = ?')
              .get(server.id, item.Id) as
              | { emby_item_id: string; is_played: number; play_count: number; last_played_date: string | null }
              | undefined;

            // If Emby assigned a new ItemId (e.g. after moving/renaming video paths), match prior state by canonical media_item_id
            const prevByMediaId = !prevByItemId
              ? (database.db
                  .prepare(`
                    SELECT emby_item_id, is_played, play_count, last_played_date
                    FROM server_item_states
                    WHERE server_id = ? AND media_item_id = ?
                    ORDER BY is_played DESC, play_count DESC, updated_at DESC
                    LIMIT 1
                  `)
                  .get(server.id, mediaItem.id) as
                  | { emby_item_id: string; is_played: number; play_count: number; last_played_date: string | null }
                  | undefined)
              : undefined;

            const prevState = prevByItemId || prevByMediaId;
            const migratedFromOldItemId = Boolean(!prevByItemId && prevByMediaId);
            const prevPlayedMs = parseIsoTimeMs(prevState?.last_played_date);

            if (isInitialSync) {
              // Baseline only: never import past Emby history; only start recording newly watched items after binding.
            } else {
              const newlyPlayed = !prevState || prevState.is_played === 0;
              const playCountIncreased = Boolean(prevState && playCount > prevState.play_count);
              // During an Emby ItemId migration (file path move/rescan), ignore LastPlayedDate resets/stamps unless playCount actually increased.
              const playedDateAdvanced = Boolean(
                !migratedFromOldItemId &&
                  lastPlayedMs !== null &&
                  prevPlayedMs !== null &&
                  lastPlayedMs - prevPlayedMs > 10 * 60 * 1000,
              );

              if (newlyPlayed || playCountIncreased || playedDateAdvanced) {
                const hasExistingUndatedDup =
                  !lastPlayedIso &&
                  Boolean(
                    database.db
                      .prepare(
                        'SELECT id FROM watch_events WHERE user_id = ? AND media_item_id = ? AND deleted_at IS NULL LIMIT 1',
                      )
                      .get(server.user_id, mediaItem.id),
                  );
                if (!hasExistingUndatedDup) {
                  const eventIso = lastPlayedIso || new Date().toISOString();
                  const source = newlyPlayed ? 'emby_poll' : 'emby_rewatch';
                  if (insertWatchEventIfNotDup(mediaItem, library, eventIso, 1, source)) {
                    eventsAdded++;
                  }
                }
              }
            }

            const effectivePlayCount =
              migratedFromOldItemId && prevState ? Math.max(playCount, prevState.play_count) : playCount;
            const effectiveLastPlayedIso = lastPlayedIso ?? prevState?.last_played_date ?? null;

            database.db
              .prepare(`
                INSERT INTO server_item_states (
                  server_id, emby_item_id, library_db_id, media_item_id,
                  is_played, play_count, last_played_date, updated_at
                ) VALUES (?, ?, ?, ?, 1, ?, ?, datetime('now'))
                ON CONFLICT(server_id, emby_item_id) DO UPDATE SET
                  library_db_id = excluded.library_db_id,
                  media_item_id = excluded.media_item_id,
                  is_played = 1,
                  play_count = excluded.play_count,
                  last_played_date = excluded.last_played_date,
                  updated_at = datetime('now')
              `)
              .run(server.id, item.Id, library.id, mediaItem.id, effectivePlayCount, effectiveLastPlayedIso);

            if (migratedFromOldItemId) {
              // Prune stale old emby_item_id row in the same library so state table stays clean
              database.db
                .prepare(`
                  DELETE FROM server_item_states
                  WHERE server_id = ? AND library_db_id = ? AND media_item_id = ? AND emby_item_id != ?
                `)
                .run(server.id, library.id, mediaItem.id, item.Id);
            }
          }
          database.db.exec('COMMIT');
        } catch (err) {
          database.db.exec('ROLLBACK');
          throw err;
        }
        await yieldEventLoop();
      }

      // 2. Resume, NextUp & Latest written in one fast transaction per library
      database.db.exec('BEGIN');
      try {
        database.db
          .prepare('DELETE FROM up_next_items WHERE server_id = ? AND library_db_id = ?')
          .run(server.id, library.id);

        resumeItems.forEach((item, localIdx) => {
          if (item.Type !== 'Movie' && item.Type !== 'Episode') return;
          const seriesItem = item.SeriesId ? seriesMap.get(item.SeriesId) : undefined;
          const mediaItem = upsertMedia(item, seriesItem);
          const pct =
            item.UserData?.PlayedPercentage ??
            (item.RunTimeTicks && item.UserData?.PlaybackPositionTicks
              ? Math.min(99, (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100)
              : 0);
          // CRITICAL: Never fabricate new Date() here! Preserve real LastPlayedDate or null + exact Emby rank!
          const lastAct = normalizeIsoDate(item.UserData?.LastPlayedDate) || null;
          const rank = globalResumeRank.get(item.Id) ?? 100 + localIdx;

          database.db
            .prepare(`
              INSERT OR REPLACE INTO up_next_items (
                user_id, server_id, library_db_id, media_item_id, kind, progress_percent, last_activity_at, sort_order
              ) VALUES (?, ?, ?, ?, 'resume', ?, ?, ?)
            `)
            .run(server.user_id, server.id, library.id, mediaItem.id, Math.round(pct * 10) / 10, lastAct, rank);
          upNextCount++;
        });

        nextUpItems.forEach((item, localIdx) => {
          if (item.Type !== 'Episode') return;
          const seriesItem = item.SeriesId ? seriesMap.get(item.SeriesId) : undefined;
          const mediaItem = upsertMedia(item, seriesItem);
          const lastAct = normalizeIsoDate(item.UserData?.LastPlayedDate) || null;
          const rank = globalNextUpRank.get(item.Id) ?? 200 + localIdx;

          database.db
            .prepare(`
              INSERT OR REPLACE INTO up_next_items (
                user_id, server_id, library_db_id, media_item_id, kind, progress_percent, last_activity_at, sort_order
              ) VALUES (?, ?, ?, ?, 'next_up', 0, ?, ?)
            `)
            .run(server.user_id, server.id, library.id, mediaItem.id, lastAct, rank);
          upNextCount++;
        });

        // 3. Latest added items per library
        database.db
          .prepare('DELETE FROM latest_items WHERE server_id = ? AND library_db_id = ?')
          .run(server.id, library.id);

        latestItems.forEach((item, localIdx) => {
          if (item.Type !== 'Movie' && item.Type !== 'Series' && item.Type !== 'Episode') return;
          const mType =
            item.Type === 'Series' ? 'series' : item.Type === 'Episode' ? 'episode' : 'movie';
          const cKey = buildLatestCanonicalKey(item);
          const tmdbId = getProviderId(item.ProviderIds, 'tmdb', 'themoviedb');
          const runtime = item.RunTimeTicks ? Math.max(0, Math.round(item.RunTimeTicks / 10_000_000 / 60)) : 0;
          const dateAdded = normalizeIsoDate(item.DateCreated) || null;
          const latestImgId = item.Type === 'Episode' && item.SeriesId ? item.SeriesId : item.Id;
          const posterSource: ImageSourceRef = {
            serverId: server.id,
            embyItemId: latestImgId,
            imageType: 'Primary',
            maxWidth: 360,
            cacheKey: `emby:latest:${server.id}:${latestImgId}:${cKey}`,
            tmdbType: mType === 'movie' ? 'movie' : 'tv',
            tmdbId: tmdbId || undefined,
          };

          database.db
            .prepare(`
              INSERT OR REPLACE INTO latest_items (
                user_id, server_id, library_db_id, emby_item_id, canonical_key,
                media_type, title, year, runtime_minutes, date_added, poster_source_json, sort_order
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)
            .run(
              server.user_id,
              server.id,
              library.id,
              item.Id,
              cKey,
              mType,
              item.Name || '未命名',
              item.ProductionYear || null,
              runtime,
              dateAdded,
              JSON.stringify(posterSource),
              localIdx,
            );
          latestCount++;
        });

        database.db.exec('COMMIT');
      } catch (err) {
        database.db.exec('ROLLBACK');
        throw err;
      }

      await yieldEventLoop();
    }

    const durationMs = Date.now() - startedAt;
    database.db
      .prepare(`
        UPDATE emby_servers
        SET initial_sync_done = 1,
            last_sync_at = ?,
            last_sync_status = 'ok',
            last_sync_error = NULL
        WHERE id = ?
      `)
      .run(new Date().toISOString(), server.id);

    logger.info('sync', `同步完成: ${server.name} (#${server.id})`, {
      libraries: enabledLibraries.length,
      eventsAdded,
      upNextCount,
      latestCount,
      durationMs,
    });

    return {
      serverId: server.id,
      serverName: server.name,
      librariesSynced: enabledLibraries.length,
      eventsAdded,
      upNextCount,
      latestCount,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const message = err instanceof Error ? err.message : String(err);
    logger.error('sync', `同步失败: ${server.name} (#${server.id})`, err, { durationMs });
    database.db
      .prepare(`
        UPDATE emby_servers
        SET last_sync_at = ?,
            last_sync_status = 'error',
            last_sync_error = ?
        WHERE id = ?
      `)
      .run(new Date().toISOString(), message.slice(0, 500), server.id);
    return {
      serverId: server.id,
      serverName: server.name,
      librariesSynced: 0,
      eventsAdded: 0,
      upNextCount: 0,
      latestCount: 0,
      durationMs,
      error: message,
    };
  }
}

export async function syncAllServersForUser(
  database: AppDatabase,
  config: AppConfig,
  userId: number,
): Promise<SyncResult[]> {
  const servers = database.db
    .prepare('SELECT id FROM emby_servers WHERE user_id = ? AND enabled = 1 ORDER BY id ASC')
    .all(userId) as Array<{ id: number }>;

  const results: SyncResult[] = [];
  for (const s of servers) {
    results.push(await syncEmbyServer(database, config, s.id));
  }
  return results;
}
