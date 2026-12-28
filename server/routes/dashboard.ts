import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { AppConfig } from '../config.js';
import { AppDatabase } from '../db.js';
import { AuthedRequest, requireAuth } from '../auth.js';
import { sha256Hex } from '../crypto.js';
import {
  ensureLatestItemPoster,
  ensureMediaImage,
  getImageCacheEpoch,
  touchCachedImage,
} from '../images.js';

const VISIBLE_LIBRARY_CLAUSE = '(we.library_db_id IS NULL OR el.is_visible = 1)';

function toLocalDayKey(isoUtc: string, tzOffsetMinutes: number): string {
  const ms = Date.parse(isoUtc);
  if (Number.isNaN(ms)) return isoUtc.slice(0, 10);
  const shifted = new Date(ms + tzOffsetMinutes * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseTzOffset(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 480;
  return Math.max(-720, Math.min(840, Math.round(n)));
}

function calculateLongestStreak(sortedDayKeys: string[]): {
  days: number;
  startDate: string | null;
  endDate: string | null;
} {
  if (sortedDayKeys.length === 0) return { days: 0, startDate: null, endDate: null };
  let bestDays = 1;
  let bestStart = sortedDayKeys[0];
  let bestEnd = sortedDayKeys[0];

  let curDays = 1;
  let curStart = sortedDayKeys[0];
  let prevMs = Date.parse(`${sortedDayKeys[0]}T00:00:00Z`);

  for (let i = 1; i < sortedDayKeys.length; i++) {
    const key = sortedDayKeys[i];
    const ms = Date.parse(`${key}T00:00:00Z`);
    if (ms - prevMs === 86_400_000) {
      curDays++;
    } else {
      curDays = 1;
      curStart = key;
    }
    if (curDays > bestDays || (curDays === bestDays && key > bestEnd)) {
      bestDays = curDays;
      bestStart = curStart;
      bestEnd = key;
    }
    prevMs = ms;
  }
  return { days: bestDays, startDate: bestStart, endDate: bestEnd };
}

function formatEpisodeRange(
  episodes: Array<{ seasonNumber: number | null; episodeNumber: number | null }>,
): string | null {
  const seen = new Set<string>();
  const normalized: Array<{ season: number; episode: number }> = [];
  for (const ep of episodes) {
    if (ep.episodeNumber === null || ep.episodeNumber === undefined) continue;
    const season = ep.seasonNumber ?? 0;
    const episode = ep.episodeNumber;
    const key = `${season}:${episode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ season, episode });
  }
  if (normalized.length === 0) return null;

  normalized.sort((a, b) => a.season - b.season || a.episode - b.episode);
  const pad = (n: number) => String(n).padStart(2, '0');
  const first = normalized[0];
  const last = normalized[normalized.length - 1];
  if (normalized.length === 1) {
    return `S${pad(first.season)}E${pad(first.episode)}`;
  }
  if (first.season === last.season) {
    return `S${pad(first.season)}E${pad(first.episode)}–E${pad(last.episode)}`;
  }
  return `S${pad(first.season)}E${pad(first.episode)}–S${pad(last.season)}E${pad(last.episode)}`;
}

function getDecadeBucket(year: number | null): string | null {
  if (!year || year < 1900) return null;
  if (year >= 2020) return '2020s';
  if (year >= 2010) return '2010s';
  if (year >= 2000) return '2000s';
  if (year >= 1990) return '1990s';
  return '1980s 及以前';
}

function calculateStreak(dayKeys: Set<string>, tzOffsetMinutes: number): number {
  const nowShifted = new Date(Date.now() + tzOffsetMinutes * 60_000);
  const fmt = (d: Date) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

  const cursor = new Date(Date.UTC(nowShifted.getUTCFullYear(), nowShifted.getUTCMonth(), nowShifted.getUTCDate()));
  if (!dayKeys.has(fmt(cursor))) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  let streak = 0;
  while (dayKeys.has(fmt(cursor))) {
    streak++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return streak;
}

function imageVersionToken(sourceJson: unknown, cachedPath: unknown, epoch = '0'): string {
  const key = String(sourceJson || cachedPath || '');
  return key ? sha256Hex(`${epoch}:${key}`).slice(0, 12) : '';
}

function mediaPosterUrl(row: Record<string, unknown>, idField = 'mediaId', epoch = '0'): string | null {
  if (row.posterPath || row.posterSourceJson || row.tmdbId) {
    const v = imageVersionToken(row.posterSourceJson || row.tmdbId, row.posterPath, epoch);
    return `/api/media/${row[idField]}/image/poster${v ? `?v=${v}` : ''}`;
  }
  return null;
}

function mediaBackdropUrl(row: Record<string, unknown>, idField = 'mediaId', epoch = '0'): string | null {
  if (row.backdropPath || row.backdropSourceJson || row.tmdbId) {
    const v = imageVersionToken(row.backdropSourceJson || row.tmdbId, row.backdropPath, epoch);
    return `/api/media/${row[idField]}/image/backdrop${v ? `?v=${v}` : ''}`;
  }
  return null;
}

function latestPosterUrl(row: Record<string, unknown>, epoch = '0'): string | null {
  if (row.posterPath || row.posterSourceJson) {
    const v = imageVersionToken(row.posterSourceJson, row.posterPath, epoch);
    return `/api/latest/${row.id}/poster${v ? `?v=${v}` : ''}`;
  }
  return null;
}

function getUserLibrariesFlat(database: AppDatabase, userId: number) {
  return database.db
    .prepare(`
      SELECT el.id, el.server_id as serverId, es.name as serverName,
             el.name, el.collection_type as collectionType,
             el.sync_enabled as syncEnabled, el.is_visible as isVisible
      FROM emby_libraries el
      JOIN emby_servers es ON es.id = el.server_id
      WHERE es.user_id = ? AND el.sync_enabled = 1
      ORDER BY es.id ASC, el.id ASC
    `)
    .all(userId)
    .map((r) => {
      const row = r as Record<string, unknown>;
      return {
        id: Number(row.id),
        serverId: Number(row.serverId),
        serverName: String(row.serverName),
        name: String(row.name),
        collectionType: String(row.collectionType),
        syncEnabled: Number(row.syncEnabled) === 1,
        isVisible: Number(row.isVisible) === 1,
      };
    });
}

function getDeduplicatedUpNext(database: AppDatabase, userId: number) {
  const rows = database.db
    .prepare(`
      SELECT u.id, u.kind, u.progress_percent as progressPercent,
             u.last_activity_at as lastActivityAt, u.sort_order as sortOrder,
             es.id as serverId, es.name as serverName,
             el.id as libraryId, el.name as libraryName,
             m.id as mediaId, m.canonical_key as canonicalKey,
             m.series_canonical_key as seriesCanonicalKey,
             m.media_type as mediaType, m.title, m.series_title as seriesTitle,
             m.season_number as seasonNumber, m.episode_number as episodeNumber,
             m.year, m.runtime_minutes as runtimeMinutes,
             m.poster_path as posterPath, m.backdrop_path as backdropPath,
             m.poster_source_json as posterSourceJson, m.backdrop_source_json as backdropSourceJson
      FROM up_next_items u
      JOIN emby_servers es ON es.id = u.server_id
      JOIN emby_libraries el ON el.id = u.library_db_id
      JOIN media_items m ON m.id = u.media_item_id
      WHERE u.user_id = ? AND el.is_visible = 1 AND el.sync_enabled = 1
      ORDER BY u.sort_order ASC, u.id ASC
    `)
    .all(userId) as Array<Record<string, unknown>>;

  const watchedMediaIds = new Set<number>();
  const latestSeriesWatchMs = new Map<string, number>();

  const watchRows = database.db
    .prepare(`
      SELECT we.media_item_id as mediaId, we.watched_at as watchedAt, we.date_known as dateKnown,
             m.series_canonical_key as seriesKey, m.canonical_key as canonicalKey
      FROM watch_events we
      JOIN media_items m ON m.id = we.media_item_id
      WHERE we.user_id = ? AND we.deleted_at IS NULL
    `)
    .all(userId) as Array<{
    mediaId: number;
    watchedAt: string;
    dateKnown: number;
    seriesKey: string | null;
    canonicalKey: string;
  }>;

  for (const w of watchRows) {
    watchedMediaIds.add(w.mediaId);
    if (w.dateKnown === 1) {
      const ms = Date.parse(w.watchedAt);
      if (!Number.isNaN(ms)) {
        const gKey = w.seriesKey || w.canonicalKey;
        const prev = latestSeriesWatchMs.get(gKey) ?? 0;
        if (ms > prev) latestSeriesWatchMs.set(gKey, ms);
      }
    }
  }

  // Group by (serverId, kind) in Emby's exact native order (sortOrder ASC) and enforce monotonic timestamps
  // so Emby's own #1 most-recent Resume/NextUp item is ALWAYS #1 even when LastPlayedDate is null!
  const perServerKind = new Map<string, Array<{ row: Record<string, unknown>; groupKey: string; rankMs: number }>>();

  for (const row of rows) {
    const groupKey = String(row.seriesCanonicalKey || row.canonicalKey);
    const directMs = row.lastActivityAt ? Date.parse(String(row.lastActivityAt)) : 0;
    const seriesMs = latestSeriesWatchMs.get(groupKey) ?? 0;
    const rawMs = Math.max(Number.isNaN(directMs) ? 0 : directMs, seriesMs);
    const bucketKey = `${row.serverId}:${row.kind}`;
    const arr = perServerKind.get(bucketKey) || [];
    arr.push({ row, groupKey, rankMs: rawMs });
    perServerKind.set(bucketKey, arr);
  }

  const allScored: Array<{ row: Record<string, unknown>; groupKey: string; rankMs: number }> = [];
  for (const arr of perServerKind.values()) {
    arr.sort((a, b) => Number(a.row.sortOrder) - Number(b.row.sortOrder));
    // Walk from oldest (bottom) to newest (top) so higher Emby native rank always has >= timestamp
    for (let i = arr.length - 2; i >= 0; i--) {
      if (arr[i].rankMs <= arr[i + 1].rankMs) {
        arr[i].rankMs = arr[i + 1].rankMs + 1000;
      }
    }
    allScored.push(...arr);
  }

  allScored.sort((a, b) => {
    if (b.rankMs !== a.rankMs) return b.rankMs - a.rankMs;
    if (a.row.kind !== b.row.kind) return a.row.kind === 'resume' ? -1 : 1;
    return Number(a.row.sortOrder) - Number(b.row.sortOrder);
  });

  const epoch = getImageCacheEpoch(database);
  const seenGroup = new Set<string>();
  const result: Array<Record<string, unknown>> = [];

  for (const { row, groupKey } of allScored) {
    const mediaId = Number(row.mediaId);
    if (row.kind === 'next_up' && watchedMediaIds.has(mediaId)) {
      continue;
    }
    if (seenGroup.has(groupKey)) continue;
    seenGroup.add(groupKey);
    const { posterSourceJson: _ps, backdropSourceJson: _bs, ...clean } = row;
    result.push({
      ...clean,
      posterUrl: mediaPosterUrl(row, 'mediaId', epoch),
      backdropUrl: mediaBackdropUrl(row, 'mediaId', epoch),
    });
    if (result.length >= 14) break;
  }

  return result;
}

function getDeduplicatedLatest(database: AppDatabase, userId: number) {
  const rows = database.db
    .prepare(`
      SELECT lt.id, lt.canonical_key as canonicalKey, lt.media_type as mediaType,
             lt.title, lt.year, lt.runtime_minutes as runtimeMinutes,
             lt.date_added as dateAdded, lt.poster_path as posterPath,
             lt.poster_source_json as posterSourceJson, lt.sort_order as sortOrder,
             es.id as serverId, es.name as serverName,
             el.id as libraryId, el.name as libraryName
      FROM latest_items lt
      JOIN emby_servers es ON es.id = lt.server_id
      JOIN emby_libraries el ON el.id = lt.library_db_id
      WHERE lt.user_id = ? AND el.is_visible = 1 AND el.sync_enabled = 1
      ORDER BY CASE WHEN lt.date_added IS NULL THEN 1 ELSE 0 END ASC,
               lt.date_added DESC, lt.sort_order ASC
    `)
    .all(userId) as Array<Record<string, unknown>>;

  const epoch = getImageCacheEpoch(database);
  const seen = new Set<string>();
  const result: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const key = String(row.canonicalKey);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      id: Number(row.id),
      mediaType: row.mediaType,
      title: row.title,
      year: row.year,
      runtimeMinutes: Number(row.runtimeMinutes || 0),
      dateAdded: row.dateAdded,
      serverId: Number(row.serverId),
      serverName: row.serverName,
      libraryId: Number(row.libraryId),
      libraryName: row.libraryName,
      posterUrl: latestPosterUrl(row, epoch),
    });
    if (result.length >= 14) break;
  }
  return result;
}

export function createDashboardRouter(database: AppDatabase, config: AppConfig): Router {
  const router = Router();

  // Legacy cached poster route
  router.get('/posters/:filename', requireAuth, (req, res) => {
    const filename = String(req.params.filename || '');
    if (!/^[a-f0-9]{16,64}\.(jpg|png|webp)$/.test(filename)) {
      res.status(400).end();
      return;
    }
    const fullPath = path.join(config.posterDir, filename);
    if (!fs.existsSync(fullPath)) {
      res.status(404).end();
      return;
    }
    touchCachedImage(config.posterDir, filename);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(filename, { root: config.posterDir });
  });

  // On-demand lazy cached Emby/TMDB image for media_items (never blocks sync!)
  router.get('/media/:id/image/:kind', requireAuth, async (req, res) => {
    const mediaId = Number(req.params.id);
    const kind = req.params.kind === 'backdrop' ? 'backdrop' : 'poster';
    if (!Number.isFinite(mediaId)) {
      res.status(400).end();
      return;
    }
    const filename = await ensureMediaImage(database, config, mediaId, kind);
    if (!filename) {
      res.status(404).end();
      return;
    }
    res.setHeader(
      'Cache-Control',
      req.query.v ? 'private, max-age=604800' : 'private, max-age=300, must-revalidate',
    );
    res.sendFile(filename, { root: config.posterDir });
  });

  // On-demand lazy cached poster for latest_items
  router.get('/latest/:id/poster', requireAuth, async (req, res) => {
    const latestId = Number(req.params.id);
    if (!Number.isFinite(latestId)) {
      res.status(400).end();
      return;
    }
    const filename = await ensureLatestItemPoster(database, config, latestId);
    if (!filename) {
      res.status(404).end();
      return;
    }
    res.setHeader(
      'Cache-Control',
      req.query.v ? 'private, max-age=604800' : 'private, max-age=300, must-revalidate',
    );
    res.sendFile(filename, { root: config.posterDir });
  });

  router.get('/dashboard', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const tzOffset = parseTzOffset(req.query.tzOffset);

    const allEvents = database.db
      .prepare(`
        SELECT we.id, we.watched_at as watchedAt, we.date_known as dateKnown,
               we.runtime_minutes as runtimeMinutes,
               m.media_type as mediaType, m.canonical_key as canonicalKey,
               m.series_canonical_key as seriesCanonicalKey
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE we.user_id = ? AND we.deleted_at IS NULL AND ${VISIBLE_LIBRARY_CLAUSE}
      `)
      .all(userId) as Array<{
      id: number;
      watchedAt: string;
      dateKnown: number;
      runtimeMinutes: number;
      mediaType: 'movie' | 'episode';
      canonicalKey: string;
      seriesCanonicalKey: string | null;
    }>;

    let totalMinutes = 0;
    let movieCount = 0;
    let episodeCount = 0;
    const uniqueShows = new Set<string>();
    const dayMap = new Map<string, { count: number; minutes: number }>();

    for (const ev of allEvents) {
      totalMinutes += ev.runtimeMinutes || 0;
      if (ev.mediaType === 'movie') {
        movieCount++;
      } else {
        episodeCount++;
        if (ev.seriesCanonicalKey) uniqueShows.add(ev.seriesCanonicalKey);
      }
      if (ev.dateKnown === 1) {
        const dayKey = toLocalDayKey(ev.watchedAt, tzOffset);
        const cur = dayMap.get(dayKey) || { count: 0, minutes: 0 };
        cur.count++;
        cur.minutes += ev.runtimeMinutes || 0;
        dayMap.set(dayKey, cur);
      }
    }

    const nowShifted = new Date(Date.now() + tzOffset * 60_000);
    const cutoff = new Date(Date.UTC(nowShifted.getUTCFullYear(), nowShifted.getUTCMonth(), nowShifted.getUTCDate()));
    cutoff.setUTCDate(cutoff.getUTCDate() - 364);
    const cutoffKey = `${cutoff.getUTCFullYear()}-${String(cutoff.getUTCMonth() + 1).padStart(2, '0')}-${String(cutoff.getUTCDate()).padStart(2, '0')}`;

    const heatmap: Array<{ date: string; count: number; minutes: number }> = [];
    for (const [date, info] of dayMap.entries()) {
      if (date >= cutoffKey) {
        heatmap.push({ date, count: info.count, minutes: info.minutes });
      }
    }
    heatmap.sort((a, b) => a.date.localeCompare(b.date));

    const epoch = getImageCacheEpoch(database);
    const recentRows = database.db
      .prepare(`
        SELECT we.id, we.watched_at as watchedAt, we.date_known as dateKnown,
               we.runtime_minutes as runtimeMinutes, we.server_name as serverName,
               we.library_name as libraryName, we.source,
               m.id as mediaId, m.media_type as mediaType, m.title, m.series_title as seriesTitle,
               m.season_number as seasonNumber, m.episode_number as episodeNumber,
               m.year, m.tmdb_id as tmdbId, m.poster_path as posterPath, m.backdrop_path as backdropPath,
               m.poster_source_json as posterSourceJson, m.backdrop_source_json as backdropSourceJson
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE we.user_id = ? AND we.deleted_at IS NULL AND we.date_known = 1 AND ${VISIBLE_LIBRARY_CLAUSE}
        ORDER BY we.watched_at DESC, we.id DESC
        LIMIT 10
      `)
      .all(userId)
      .map((r) => {
        const row = r as Record<string, unknown>;
        const { posterSourceJson: _ps, backdropSourceJson: _bs, ...clean } = row;
        return {
          ...clean,
          localDate: toLocalDayKey(String(row.watchedAt), tzOffset),
          posterUrl: mediaPosterUrl(row, 'mediaId', epoch),
          backdropUrl: mediaBackdropUrl(row, 'mediaId', epoch),
        };
      });

    const servers = database.db
      .prepare(`
        SELECT id, name, enabled, last_sync_at as lastSyncAt,
               last_sync_status as lastSyncStatus, last_sync_error as lastSyncError
        FROM emby_servers
        WHERE user_id = ?
        ORDER BY id ASC
      `)
      .all(userId);

    res.json({
      summary: {
        totalMinutes,
        totalWatches: allEvents.length,
        movieCount,
        episodeCount,
        uniqueShowsCount: uniqueShows.size,
        activeDays365: heatmap.length,
        currentStreakDays: calculateStreak(new Set(dayMap.keys()), tzOffset),
      },
      upNext: getDeduplicatedUpNext(database, userId),
      latest: getDeduplicatedLatest(database, userId),
      recentHistory: recentRows,
      heatmap,
      libraries: getUserLibrariesFlat(database, userId),
      servers,
    });
  });

  router.get('/history', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const tzOffset = parseTzOffset(req.query.tzOffset);
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || 'all');
    const serverId = req.query.serverId ? Number(req.query.serverId) : null;
    const dateFilter = String(req.query.date || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(10, Number(req.query.limit || 48)));
    const offset = (page - 1) * limit;

    const conditions = ['we.user_id = ?', 'we.deleted_at IS NULL', 'we.date_known = 1', VISIBLE_LIBRARY_CLAUSE];
    const params: (string | number)[] = [userId];

    if (type === 'movie' || type === 'episode') {
      conditions.push('m.media_type = ?');
      params.push(type);
    }
    if (serverId && Number.isFinite(serverId)) {
      conditions.push('we.server_id = ?');
      params.push(serverId);
    }
    if (q) {
      conditions.push('(m.title LIKE ? OR m.series_title LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like);
    }

    const baseWhereSql = conditions.join(' AND ');

    const calRows = database.db
      .prepare(`
        SELECT we.watched_at as watchedAt, we.runtime_minutes as runtimeMinutes
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE ${baseWhereSql} AND we.date_known = 1
      `)
      .all(...params) as Array<{ watchedAt: string; runtimeMinutes: number }>;

    const calendarMap = new Map<string, { count: number; minutes: number }>();
    for (const cr of calRows) {
      const dk = toLocalDayKey(cr.watchedAt, tzOffset);
      const cur = calendarMap.get(dk) || { count: 0, minutes: 0 };
      cur.count++;
      cur.minutes += cr.runtimeMinutes || 0;
      calendarMap.set(dk, cur);
    }
    const calendarCounts = Array.from(calendarMap.entries())
      .map(([date, info]) => ({ date, count: info.count, minutes: info.minutes }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const yearSet = new Set<string>();
    for (const c of calendarCounts) {
      yearSet.add(c.date.slice(0, 4));
    }
    const availableYears = Array.from(yearSet).sort((a, b) => b.localeCompare(a));

    let whereSql = baseWhereSql;
    const itemParams = [...params];
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
      const [yy, mm, dd] = dateFilter.split('-').map(Number);
      const startUtcMs = Date.UTC(yy, mm - 1, dd, 0, 0, 0) - tzOffset * 60_000;
      const endUtcMs = startUtcMs + 24 * 60 * 60 * 1000;
      whereSql += ' AND we.watched_at >= ? AND we.watched_at < ?';
      itemParams.push(new Date(startUtcMs).toISOString(), new Date(endUtcMs).toISOString());
    }

    const countRow = database.db
      .prepare(`
        SELECT COUNT(*) as total
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE ${whereSql}
      `)
      .get(...itemParams) as { total: number };

    const epoch = getImageCacheEpoch(database);
    const items = database.db
      .prepare(`
        SELECT we.id, we.watched_at as watchedAt, we.date_known as dateKnown,
               we.runtime_minutes as runtimeMinutes, we.server_id as serverId,
               we.server_name as serverName, we.library_name as libraryName, we.source,
               m.id as mediaId, m.media_type as mediaType, m.title, m.series_title as seriesTitle,
               m.season_number as seasonNumber, m.episode_number as episodeNumber,
               m.year, m.tmdb_id as tmdbId, m.poster_path as posterPath, m.backdrop_path as backdropPath,
               m.poster_source_json as posterSourceJson, m.backdrop_source_json as backdropSourceJson
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE ${whereSql}
        ORDER BY we.date_known DESC, we.watched_at DESC, we.id DESC
        LIMIT ? OFFSET ?
      `)
      .all(...itemParams, limit, offset)
      .map((r) => {
        const row = r as Record<string, unknown>;
        const { posterSourceJson: _ps, backdropSourceJson: _bs, ...clean } = row;
        return {
          ...clean,
          localDate: Number(row.dateKnown) === 1 ? toLocalDayKey(String(row.watchedAt), tzOffset) : null,
          posterUrl: mediaPosterUrl(row, 'mediaId', epoch),
          backdropUrl: mediaBackdropUrl(row, 'mediaId', epoch),
        };
      });

    res.json({
      total: countRow.total,
      page,
      limit,
      items,
      calendarCounts,
      availableYears,
      libraries: getUserLibrariesFlat(database, userId),
    });
  });

  router.delete('/history/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const result = database.db
      .prepare(`
        UPDATE watch_events
        SET deleted_at = datetime('now')
        WHERE id = ? AND user_id = ? AND deleted_at IS NULL
      `)
      .run(id, req.user!.id);

    if (result.changes === 0) {
      res.status(404).json({ error: '记录不存在或已删除' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/stats', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const tzOffset = parseTzOffset(req.query.tzOffset);
    const yearParam = String(req.query.year || 'all');

    const rows = database.db
      .prepare(`
        SELECT we.id, we.watched_at as watchedAt, we.date_known as dateKnown,
               we.runtime_minutes as runtimeMinutes, we.server_name as serverName,
               we.source,
               m.id as mediaId, m.media_type as mediaType, m.canonical_key as canonicalKey,
               m.series_canonical_key as seriesCanonicalKey,
               m.title, m.series_title as seriesTitle, m.year,
               m.poster_path as posterPath, m.poster_source_json as posterSourceJson
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE we.user_id = ? AND we.deleted_at IS NULL AND ${VISIBLE_LIBRARY_CLAUSE}
      `)
      .all(userId) as Array<{
      id: number;
      watchedAt: string;
      dateKnown: number;
      runtimeMinutes: number;
      serverName: string;
      source: string;
      mediaId: number;
      mediaType: 'movie' | 'episode';
      canonicalKey: string;
      seriesCanonicalKey: string | null;
      title: string;
      seriesTitle: string | null;
      year: number | null;
      posterPath: string | null;
      posterSourceJson: string | null;
    }>;

    const yearsSet = new Set<string>();
    const enriched = rows.map((r) => {
      const localDate = r.dateKnown === 1 ? toLocalDayKey(r.watchedAt, tzOffset) : null;
      if (localDate) yearsSet.add(localDate.slice(0, 4));
      return { ...r, localDate };
    });

    const filtered =
      yearParam === 'all'
        ? enriched
        : enriched.filter((r) => r.localDate && r.localDate.startsWith(`${yearParam}-`));

    let totalMinutes = 0;
    let movieCount = 0;
    let episodeCount = 0;
    let rewatchCount = 0;
    let datedWatches = 0;
    let datedMinutes = 0;

    const uniqueMovies = new Set<string>();
    const uniqueShows = new Set<string>();
    const dayMap = new Map<string, { count: number; minutes: number }>();
    const monthMap = new Map<string, { watches: number; minutes: number; movies: number; episodes: number }>();
    const showMap = new Map<
      string,
      { seriesTitle: string; episodes: number; minutes: number; posterUrl: string | null }
    >();

    const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    const weekdays = WEEKDAY_LABELS.map((label, index) => ({ index, label, count: 0, minutes: 0 }));
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0, minutes: 0 }));

    const DECADE_ORDER = ['2020s', '2010s', '2000s', '1990s', '1980s 及以前'];
    const decadeMap = new Map<string, { count: number; minutes: number }>();

    const epoch = getImageCacheEpoch(database);
    for (const r of filtered) {
      const mins = r.runtimeMinutes || 0;
      totalMinutes += mins;
      if (r.source === 'emby_rewatch') rewatchCount++;

      if (r.mediaType === 'movie') {
        movieCount++;
        uniqueMovies.add(r.canonicalKey);
      } else {
        episodeCount++;
        const skey = r.seriesCanonicalKey || r.seriesTitle || r.title;
        uniqueShows.add(skey);
        const pUrl = mediaPosterUrl(r as unknown as Record<string, unknown>, 'mediaId', epoch);
        const curShow = showMap.get(skey) || {
          seriesTitle: r.seriesTitle || r.title,
          episodes: 0,
          minutes: 0,
          posterUrl: pUrl,
        };
        curShow.episodes++;
        curShow.minutes += mins;
        if (!curShow.posterUrl && pUrl) curShow.posterUrl = pUrl;
        showMap.set(skey, curShow);
      }

      const decade = getDecadeBucket(r.year);
      if (decade) {
        const curD = decadeMap.get(decade) || { count: 0, minutes: 0 };
        curD.count++;
        curD.minutes += mins;
        decadeMap.set(decade, curD);
      }

      if (r.localDate) {
        datedWatches++;
        datedMinutes += mins;

        const curDay = dayMap.get(r.localDate) || { count: 0, minutes: 0 };
        curDay.count++;
        curDay.minutes += mins;
        dayMap.set(r.localDate, curDay);

        const monthKey = r.localDate.slice(0, 7);
        const curMonth = monthMap.get(monthKey) || { watches: 0, minutes: 0, movies: 0, episodes: 0 };
        curMonth.watches++;
        curMonth.minutes += mins;
        if (r.mediaType === 'movie') curMonth.movies++;
        else curMonth.episodes++;
        monthMap.set(monthKey, curMonth);

        const rawMs = Date.parse(r.watchedAt);
        if (!Number.isNaN(rawMs)) {
          const shifted = new Date(rawMs + tzOffset * 60_000);
          const wdIdx = (shifted.getUTCDay() + 6) % 7; // 0=Mon..6=Sun
          weekdays[wdIdx].count++;
          weekdays[wdIdx].minutes += mins;

          const hr = shifted.getUTCHours();
          hours[hr].count++;
          hours[hr].minutes += mins;
        }
      }
    }

    const availableYears = Array.from(yearsSet).sort((a, b) => b.localeCompare(a));
    const sortedDayKeys = Array.from(dayMap.keys()).sort((a, b) => a.localeCompare(b));
    const longestStreak = calculateLongestStreak(sortedDayKeys);
    const currentStreak = calculateStreak(new Set(dayMap.keys()), tzOffset);

    let bingeDay: { date: string; count: number; minutes: number } | null = null;
    for (const [date, info] of dayMap.entries()) {
      if (
        !bingeDay ||
        info.minutes > bingeDay.minutes ||
        (info.minutes === bingeDay.minutes && info.count > bingeDay.count) ||
        (info.minutes === bingeDay.minutes && info.count === bingeDay.count && date > bingeDay.date)
      ) {
        bingeDay = { date, count: info.count, minutes: info.minutes };
      }
    }

    // Best 2-hour contiguous peak window across 24h
    let peakHourRange: string | null = null;
    if (datedWatches > 0) {
      let bestStart = 0;
      let bestSum = -1;
      for (let h = 0; h < 24; h++) {
        const sum = hours[h].count + hours[(h + 1) % 24].count;
        if (sum > bestSum) {
          bestSum = sum;
          bestStart = h;
        }
      }
      if (bestSum > 0) {
        const endH = (bestStart + 2) % 24;
        peakHourRange = `${String(bestStart).padStart(2, '0')}:00–${String(endH).padStart(2, '0')}:00`;
      }
    }

    const availableMonths = Array.from(monthMap.keys()).sort((a, b) => b.localeCompare(a));

    const monthly = Array.from(monthMap.entries())
      .map(([month, info]) => ({ month, ...info }))
      .sort((a, b) => a.month.localeCompare(b.month))
      .slice(-12);

    const decades = DECADE_ORDER.filter((label) => decadeMap.has(label)).map((label) => ({
      label,
      ...decadeMap.get(label)!,
    }));

    const showsAll = Array.from(showMap.values());
    const topShowsByEpisodes = [...showsAll]
      .sort((a, b) => b.episodes - a.episodes || b.minutes - a.minutes)
      .slice(0, 10);
    const topShowsByMinutes = [...showsAll]
      .sort((a, b) => b.minutes - a.minutes || b.episodes - a.episodes)
      .slice(0, 10);

    res.json({
      year: yearParam,
      availableYears,
      availableMonths,
      totals: {
        totalMinutes,
        totalWatches: filtered.length,
        movieCount,
        episodeCount,
        uniqueMovies: uniqueMovies.size,
        uniqueShows: uniqueShows.size,
        activeDays: dayMap.size,
      },
      highlights: {
        longestStreak,
        currentStreak,
        bingeDay,
        avgItemsPerActiveDay: dayMap.size > 0 ? Number((datedWatches / dayMap.size).toFixed(1)) : 0,
        avgMinutesPerActiveDay: dayMap.size > 0 ? Math.round(datedMinutes / dayMap.size) : 0,
        rewatchCount,
      },
      monthly,
      weekdays,
      hours,
      peakHourRange,
      decades,
      topShows: topShowsByEpisodes,
      topShowsByEpisodes,
      topShowsByMinutes,
      libraries: getUserLibrariesFlat(database, userId),
    });
  });

  router.get('/stats/month', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const tzOffset = parseTzOffset(req.query.tzOffset);
    const monthParam = String(req.query.month || '').trim();

    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam)) {
      res.status(400).json({ error: '月份格式无效，应为 YYYY-MM' });
      return;
    }

    const [yy, mm] = monthParam.split('-').map(Number);
    const startUtcMs = Date.UTC(yy, mm - 1, 1, 0, 0, 0) - tzOffset * 60_000;
    const endUtcMs = Date.UTC(yy, mm, 1, 0, 0, 0) - tzOffset * 60_000;

    const rows = database.db
      .prepare(`
        SELECT we.id, we.watched_at as watchedAt, we.runtime_minutes as runtimeMinutes,
               m.id as mediaId, m.media_type as mediaType, m.canonical_key as canonicalKey,
               m.series_canonical_key as seriesCanonicalKey,
               m.title, m.series_title as seriesTitle,
               m.season_number as seasonNumber, m.episode_number as episodeNumber,
               m.year, m.poster_path as posterPath, m.poster_source_json as posterSourceJson
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE we.user_id = ?
          AND we.deleted_at IS NULL
          AND we.date_known = 1
          AND ${VISIBLE_LIBRARY_CLAUSE}
          AND we.watched_at >= ?
          AND we.watched_at < ?
        ORDER BY we.watched_at DESC, we.id DESC
      `)
      .all(userId, new Date(startUtcMs).toISOString(), new Date(endUtcMs).toISOString()) as Array<{
      id: number;
      watchedAt: string;
      runtimeMinutes: number;
      mediaId: number;
      mediaType: 'movie' | 'episode';
      canonicalKey: string;
      seriesCanonicalKey: string | null;
      title: string;
      seriesTitle: string | null;
      seasonNumber: number | null;
      episodeNumber: number | null;
      year: number | null;
      posterPath: string | null;
      posterSourceJson: string | null;
    }>;

    let totalMinutes = 0;
    let totalWatches = 0;
    let episodeCount = 0;
    let movieCount = 0;
    const monthActiveDays = new Set<string>();

    const showMap = new Map<
      string,
      {
        key: string;
        seriesTitle: string;
        posterUrl: string | null;
        episodes: number;
        minutes: number;
        days: Set<string>;
        lastWatchedDate: string;
        episodeNums: Array<{ seasonNumber: number | null; episodeNumber: number | null }>;
      }
    >();

    const movieMap = new Map<
      string,
      {
        key: string;
        title: string;
        year: number | null;
        posterUrl: string | null;
        watches: number;
        minutes: number;
        days: Set<string>;
        lastWatchedDate: string;
      }
    >();

    const epoch = getImageCacheEpoch(database);
    for (const r of rows) {
      const localDate = toLocalDayKey(r.watchedAt, tzOffset);
      if (!localDate.startsWith(`${monthParam}-`)) continue;

      const mins = r.runtimeMinutes || 0;
      totalWatches++;
      totalMinutes += mins;
      monthActiveDays.add(localDate);
      const pUrl = mediaPosterUrl(r as unknown as Record<string, unknown>, 'mediaId', epoch);

      if (r.mediaType === 'episode') {
        episodeCount++;
        const skey = r.seriesCanonicalKey || r.seriesTitle || r.title;
        let cur = showMap.get(skey);
        if (!cur) {
          cur = {
            key: skey,
            seriesTitle: r.seriesTitle || r.title,
            posterUrl: pUrl,
            episodes: 0,
            minutes: 0,
            days: new Set<string>(),
            lastWatchedDate: localDate,
            episodeNums: [],
          };
          showMap.set(skey, cur);
        }
        cur.episodes++;
        cur.minutes += mins;
        cur.days.add(localDate);
        if (localDate > cur.lastWatchedDate) cur.lastWatchedDate = localDate;
        if (!cur.posterUrl && pUrl) cur.posterUrl = pUrl;
        cur.episodeNums.push({ seasonNumber: r.seasonNumber, episodeNumber: r.episodeNumber });
      } else {
        movieCount++;
        const mkey = r.canonicalKey || r.title;
        let cur = movieMap.get(mkey);
        if (!cur) {
          cur = {
            key: mkey,
            title: r.title,
            year: r.year,
            posterUrl: pUrl,
            watches: 0,
            minutes: 0,
            days: new Set<string>(),
            lastWatchedDate: localDate,
          };
          movieMap.set(mkey, cur);
        }
        cur.watches++;
        cur.minutes += mins;
        cur.days.add(localDate);
        if (localDate > cur.lastWatchedDate) cur.lastWatchedDate = localDate;
        if (!cur.posterUrl && pUrl) cur.posterUrl = pUrl;
      }
    }

    const shows = Array.from(showMap.values())
      .map((s) => ({
        key: s.key,
        seriesTitle: s.seriesTitle,
        posterUrl: s.posterUrl,
        episodes: s.episodes,
        minutes: s.minutes,
        activeDays: s.days.size,
        lastWatchedDate: s.lastWatchedDate,
        episodeRange: formatEpisodeRange(s.episodeNums),
      }))
      .sort(
        (a, b) =>
          b.episodes - a.episodes ||
          b.minutes - a.minutes ||
          b.lastWatchedDate.localeCompare(a.lastWatchedDate),
      );

    const movies = Array.from(movieMap.values())
      .map((m) => ({
        key: m.key,
        title: m.title,
        year: m.year,
        posterUrl: m.posterUrl,
        watches: m.watches,
        minutes: m.minutes,
        activeDays: m.days.size,
        lastWatchedDate: m.lastWatchedDate,
      }))
      .sort(
        (a, b) =>
          b.lastWatchedDate.localeCompare(a.lastWatchedDate) ||
          b.minutes - a.minutes ||
          a.title.localeCompare(b.title),
      );

    res.json({
      month: monthParam,
      summary: {
        totalWatches,
        totalMinutes,
        activeDays: monthActiveDays.size,
        showCount: shows.length,
        episodeCount,
        movieCount,
        uniqueMovies: movies.length,
      },
      shows,
      movies,
    });
  });

  router.get('/export', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const format = String(req.query.format || 'json').toLowerCase();
    const onlyVisible = req.query.onlyVisible === 'true';

    const rows = database.db
      .prepare(`
        SELECT we.watched_at as watchedAt, we.date_known as dateKnown,
               we.runtime_minutes as runtimeMinutes, we.server_name as serverName,
               we.library_name as libraryName, we.source,
               m.media_type as mediaType, m.title, m.series_title as seriesTitle,
               m.season_number as seasonNumber, m.episode_number as episodeNumber,
               m.year, m.tmdb_id as tmdbId, m.imdb_id as imdbId, m.tvdb_id as tvdbId
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE we.user_id = ? AND we.deleted_at IS NULL
          ${onlyVisible ? `AND ${VISIBLE_LIBRARY_CLAUSE}` : ''}
        ORDER BY we.watched_at DESC
      `)
      .all(userId) as Array<Record<string, unknown>>;

    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === 'csv') {
      const headers = [
        'watchedAt',
        'dateKnown',
        'mediaType',
        'seriesTitle',
        'seasonNumber',
        'episodeNumber',
        'title',
        'year',
        'runtimeMinutes',
        'serverName',
        'libraryName',
        'tmdbId',
        'imdbId',
      ];
      const csvEscape = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        headers.join(','),
        ...rows.map((r) => headers.map((h) => csvEscape(r[h])).join(',')),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="embytracktv-history-${dateStamp}.csv"`);
      res.send('\uFEFF' + lines.join('\r\n'));
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="embytracktv-history-${dateStamp}.json"`);
    res.send(JSON.stringify({ exportedAt: new Date().toISOString(), count: rows.length, items: rows }, null, 2));
  });

  return router;
}
