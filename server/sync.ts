import { AppConfig } from './config.js';
import { AppDatabase, EmbyLibraryRow, EmbyServerRow, MediaItemRow } from './db.js';
import { decryptSecret } from './crypto.js';
import {
  downloadEmbyImage,
  EmbyItem,
  getEmbyUserViews,
  getLibrarySeriesMap,
  getNextUpInLibrary,
  getPlayedItemsInLibrary,
  getResumeItemsInLibrary,
} from './emby.js';
import { fetchTmdbMetadata, savePosterToDisk } from './tmdb.js';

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

  for (const v of views) {
    const colType = (v.CollectionType || 'unknown').toLowerCase();
    const shouldSyncDefault = IGNORED_COLLECTION_TYPES.has(colType) ? 0 : 1;
    upsert.run(server.id, v.Id, v.Name, colType, shouldSyncDefault, shouldSyncDefault);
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
  skipped?: boolean;
  error?: string;
}

export async function syncEmbyServer(
  database: AppDatabase,
  config: AppConfig,
  serverId: number,
  tmdbApiKeyOverride?: string,
): Promise<SyncResult> {
  const existingPromise = activeSyncPromises.get(serverId);
  if (existingPromise) {
    return existingPromise;
  }

  const promise = runSyncEmbyServer(database, config, serverId, tmdbApiKeyOverride).finally(() => {
    activeSyncPromises.delete(serverId);
  });
  activeSyncPromises.set(serverId, promise);
  return promise;
}

async function runSyncEmbyServer(
  database: AppDatabase,
  config: AppConfig,
  serverId: number,
  tmdbApiKeyOverride?: string,
): Promise<SyncResult> {
  const server = database.db
    .prepare('SELECT * FROM emby_servers WHERE id = ?')
    .get(serverId) as unknown as EmbyServerRow | undefined;

  if (!server) {
    throw new Error('Emby 服务器不存在');
  }

  try {
    const token = decryptSecret(server.token_enc, config.appSecret);

    // Resolve optional TMDB API key (user setting > env)
    let tmdbKey = tmdbApiKeyOverride ?? '';
    if (!tmdbKey) {
      const userRow = database.db
        .prepare('SELECT tmdb_api_key_enc FROM users WHERE id = ?')
        .get(server.user_id) as { tmdb_api_key_enc: string | null } | undefined;
      if (userRow?.tmdb_api_key_enc) {
        try {
          tmdbKey = decryptSecret(userRow.tmdb_api_key_enc, config.appSecret);
        } catch {
          tmdbKey = '';
        }
      }
      if (!tmdbKey) tmdbKey = config.tmdbApiKeyEnv;
    }

    // Refresh library list
    const libraries = await refreshServerLibraries(database, config, server);
    const enabledLibraries = libraries.filter((l) => l.sync_enabled === 1);

    const isInitialSync = server.initial_sync_done === 0;
    const shouldImportInitial = server.import_history === 1;

    let eventsAdded = 0;
    let upNextCount = 0;

    // Cache TMDB lookups within this sync run per series/movie
    const tmdbEnrichedCache = new Map<string, { posterFile?: string; genres?: string[]; overview?: string }>();
    const posterFetchedThisRun = new Set<string>();

    const upsertMedia = async (item: EmbyItem, seriesItem?: EmbyItem): Promise<MediaItemRow> => {
      const iden = buildCanonicalIdentity(item, seriesItem);
      const existing = database.db
        .prepare('SELECT * FROM media_items WHERE canonical_key = ?')
        .get(iden.canonicalKey) as unknown as MediaItemRow | undefined;

      let posterPath = existing?.poster_path || null;
      let genres = iden.genres;
      let overview = iden.overview || existing?.overview || null;
      let tmdbEnriched = existing?.tmdb_enriched || 0;

      // Optional TMDB enrichment (for movie or parent series)
      if (tmdbKey && iden.tmdbId && !tmdbEnriched) {
        const tmdbCacheKey = `${iden.mediaType === 'movie' ? 'movie' : 'tv'}:${iden.tmdbId}`;
        let tmdbData = tmdbEnrichedCache.get(tmdbCacheKey);
        if (!tmdbData) {
          const fetched = await fetchTmdbMetadata(
            tmdbKey,
            iden.mediaType === 'movie' ? 'movie' : 'tv',
            iden.tmdbId,
            config.posterDir,
          );
          tmdbData = fetched || {};
          tmdbEnrichedCache.set(tmdbCacheKey, tmdbData);
        }
        if (tmdbData.posterFile) posterPath = tmdbData.posterFile;
        if (tmdbData.genres && tmdbData.genres.length > 0 && genres.length === 0) {
          genres = tmdbData.genres;
        }
        if (tmdbData.overview && !overview) overview = tmdbData.overview;
        tmdbEnriched = 1;
      }

      // Fallback: download poster from Emby and cache locally
      if (!posterPath) {
        const imageTargetId =
          iden.mediaType === 'episode' && (seriesItem?.Id || item.SeriesId)
            ? seriesItem?.Id || item.SeriesId!
            : item.Id;
        const posterKey = iden.seriesCanonicalKey || iden.canonicalKey;
        if (!posterFetchedThisRun.has(posterKey)) {
          posterFetchedThisRun.add(posterKey);
          const downloaded = await downloadEmbyImage(server.base_url, token, imageTargetId, 'Primary', 360);
          if (downloaded) {
            posterPath = savePosterToDisk(
              config.posterDir,
              `emby:${posterKey}`,
              downloaded.buffer,
              downloaded.contentType,
            );
          }
        } else if (iden.seriesCanonicalKey) {
          // Reuse poster already saved for sibling episode of same series
          const sibling = database.db
            .prepare(
              'SELECT poster_path FROM media_items WHERE series_canonical_key = ? AND poster_path IS NOT NULL LIMIT 1',
            )
            .get(iden.seriesCanonicalKey) as { poster_path: string } | undefined;
          if (sibling?.poster_path) posterPath = sibling.poster_path;
        }
      }

      const genresJson = JSON.stringify(
        genres.length > 0 ? genres : existing ? JSON.parse(existing.genres_json || '[]') : [],
      );
      const runtime = iden.runtimeMinutes > 0 ? iden.runtimeMinutes : existing?.runtime_minutes || 0;

      if (existing) {
        database.db
          .prepare(`
            UPDATE media_items
            SET title = ?, series_title = ?, season_number = ?, episode_number = ?,
                year = COALESCE(?, year), runtime_minutes = ?, genres_json = ?,
                overview = COALESCE(?, overview),
                tmdb_id = COALESCE(?, tmdb_id), imdb_id = COALESCE(?, imdb_id), tvdb_id = COALESCE(?, tvdb_id),
                poster_path = COALESCE(?, poster_path), tmdb_enriched = ?, updated_at = datetime('now')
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
            overview,
            iden.tmdbId,
            iden.imdbId,
            iden.tvdbId,
            posterPath,
            tmdbEnriched,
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
            overview, tmdb_id, imdb_id, tvdb_id, poster_path, tmdb_enriched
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
          overview,
          iden.tmdbId,
          iden.imdbId,
          iden.tvdbId,
          posterPath,
          tmdbEnriched,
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
      // Check if an identical canonical media event already exists within ±10 minutes (including soft-deleted!)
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
        // Undated manual mark: only store once per user/media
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

    // Clear stale up_next rows for disabled libraries of this server
    database.db
      .prepare(`
        DELETE FROM up_next_items
        WHERE server_id = ? AND library_db_id NOT IN (
          SELECT id FROM emby_libraries WHERE server_id = ? AND sync_enabled = 1
        )
      `)
      .run(server.id, server.id);

    for (const library of enabledLibraries) {
      const seriesMap = await getLibrarySeriesMap(
        server.base_url,
        token,
        server.emby_user_id,
        library.emby_library_id,
      );

      // 1. Played items -> watch_events
      const playedItems = await getPlayedItemsInLibrary(
        server.base_url,
        token,
        server.emby_user_id,
        library.emby_library_id,
      );

      for (const item of playedItems) {
        if (item.Type !== 'Movie' && item.Type !== 'Episode') continue;
        const seriesItem = item.SeriesId ? seriesMap.get(item.SeriesId) : undefined;
        const mediaItem = await upsertMedia(item, seriesItem);

        const playCount = Math.max(1, item.UserData?.PlayCount ?? 1);
        const lastPlayedIso = normalizeIsoDate(item.UserData?.LastPlayedDate);
        const lastPlayedMs = parseIsoTimeMs(lastPlayedIso);

        const prevState = database.db
          .prepare('SELECT * FROM server_item_states WHERE server_id = ? AND emby_item_id = ?')
          .get(server.id, item.Id) as
          | {
              is_played: number;
              play_count: number;
              last_played_date: string | null;
            }
          | undefined;

        const prevPlayedMs = parseIsoTimeMs(prevState?.last_played_date);

        if (isInitialSync) {
          if (shouldImportInitial) {
            if (lastPlayedIso) {
              if (insertWatchEventIfNotDup(mediaItem, library, lastPlayedIso, 1, 'initial_import')) {
                eventsAdded++;
              }
            } else {
              // Manually marked played in Emby without date -> keep record marked date_known=0 (won't pollute today's heatmap)
              insertWatchEventIfNotDup(
                mediaItem,
                library,
                new Date().toISOString(),
                0,
                'initial_import_undated',
              );
            }
          }
        } else {
          const newlyPlayed = !prevState || prevState.is_played === 0;
          const playCountIncreased = Boolean(prevState && playCount > prevState.play_count);
          const playedDateAdvanced = Boolean(
            lastPlayedMs !== null &&
              prevPlayedMs !== null &&
              lastPlayedMs - prevPlayedMs > 10 * 60 * 1000,
          );

          if (newlyPlayed || playCountIncreased || playedDateAdvanced) {
            const eventIso = lastPlayedIso || new Date().toISOString();
            const dateKnown = lastPlayedIso || newlyPlayed ? 1 : 0;
            const source = newlyPlayed ? 'emby_poll' : 'emby_rewatch';
            if (insertWatchEventIfNotDup(mediaItem, library, eventIso, dateKnown, source)) {
              eventsAdded++;
            }
          }
        }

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
          .run(server.id, item.Id, library.id, mediaItem.id, playCount, lastPlayedIso);
      }

      // 2. Resume & NextUp items
      database.db
        .prepare('DELETE FROM up_next_items WHERE server_id = ? AND library_db_id = ?')
        .run(server.id, library.id);

      const resumeItems = await getResumeItemsInLibrary(
        server.base_url,
        token,
        server.emby_user_id,
        library.emby_library_id,
      ).catch(() => [] as EmbyItem[]);

      let sortIdx = 0;
      for (const item of resumeItems) {
        if (item.Type !== 'Movie' && item.Type !== 'Episode') continue;
        const seriesItem = item.SeriesId ? seriesMap.get(item.SeriesId) : undefined;
        const mediaItem = await upsertMedia(item, seriesItem);
        const pct =
          item.UserData?.PlayedPercentage ??
          (item.RunTimeTicks && item.UserData?.PlaybackPositionTicks
            ? Math.min(99, (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100)
            : 0);
        const lastAct = normalizeIsoDate(item.UserData?.LastPlayedDate) || new Date().toISOString();

        database.db
          .prepare(`
            INSERT OR REPLACE INTO up_next_items (
              user_id, server_id, library_db_id, media_item_id, kind, progress_percent, last_activity_at, sort_order
            ) VALUES (?, ?, ?, ?, 'resume', ?, ?, ?)
          `)
          .run(server.user_id, server.id, library.id, mediaItem.id, Math.round(pct * 10) / 10, lastAct, sortIdx++);
        upNextCount++;
      }

      const nextUpItems = await getNextUpInLibrary(
        server.base_url,
        token,
        server.emby_user_id,
        library.emby_library_id,
      ).catch(() => [] as EmbyItem[]);

      for (const item of nextUpItems) {
        if (item.Type !== 'Episode') continue;
        const seriesItem = item.SeriesId ? seriesMap.get(item.SeriesId) : undefined;
        const mediaItem = await upsertMedia(item, seriesItem);
        const lastAct = normalizeIsoDate(item.UserData?.LastPlayedDate) || null;

        database.db
          .prepare(`
            INSERT OR REPLACE INTO up_next_items (
              user_id, server_id, library_db_id, media_item_id, kind, progress_percent, last_activity_at, sort_order
            ) VALUES (?, ?, ?, ?, 'next_up', 0, ?, ?)
          `)
          .run(server.user_id, server.id, library.id, mediaItem.id, lastAct, sortIdx++);
        upNextCount++;
      }
    }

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

    return {
      serverId: server.id,
      serverName: server.name,
      librariesSynced: enabledLibraries.length,
      eventsAdded,
      upNextCount,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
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
