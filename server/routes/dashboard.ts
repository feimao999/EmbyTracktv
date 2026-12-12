import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { AppConfig } from '../config.js';
import { AppDatabase } from '../db.js';
import { AuthedRequest, requireAuth } from '../auth.js';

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
  if (!Number.isFinite(n)) return 480; // Default UTC+8
  return Math.max(-720, Math.min(840, Math.round(n)));
}

function calculateStreak(dayKeys: Set<string>, tzOffsetMinutes: number): number {
  const nowShifted = new Date(Date.now() + tzOffsetMinutes * 60_000);
  const fmt = (d: Date) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

  const cursor = new Date(Date.UTC(nowShifted.getUTCFullYear(), nowShifted.getUTCMonth(), nowShifted.getUTCDate()));
  // If nothing watched today yet, allow streak ending yesterday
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
             m.poster_path as posterPath, m.backdrop_path as backdropPath
      FROM up_next_items u
      JOIN emby_servers es ON es.id = u.server_id
      JOIN emby_libraries el ON el.id = u.library_db_id
      JOIN media_items m ON m.id = u.media_item_id
      WHERE u.user_id = ? AND el.is_visible = 1 AND el.sync_enabled = 1
    `)
    .all(userId) as Array<Record<string, unknown>>;

  // Gather all media_item_ids already watched across ALL servers + latest watch timestamp per series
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

  // Sort by true most-recent activity (Resume LastPlayedDate OR latest watched episode of that series) DESC
  const scored = rows.map((row) => {
    const groupKey = String(row.seriesCanonicalKey || row.canonicalKey);
    const directMs = row.lastActivityAt ? Date.parse(String(row.lastActivityAt)) : 0;
    const seriesMs = latestSeriesWatchMs.get(groupKey) ?? 0;
    const effectiveMs = Math.max(Number.isNaN(directMs) ? 0 : directMs, seriesMs);
    return { row, groupKey, effectiveMs };
  });

  scored.sort((a, b) => {
    if (b.effectiveMs !== a.effectiveMs) return b.effectiveMs - a.effectiveMs;
    if (a.row.kind !== b.row.kind) return a.row.kind === 'resume' ? -1 : 1;
    return Number(a.row.sortOrder) - Number(b.row.sortOrder);
  });

  const seenGroup = new Set<string>();
  const result: Array<Record<string, unknown>> = [];

  for (const { row, groupKey } of scored) {
    const mediaId = Number(row.mediaId);
    // If an episode is listed as "next_up" on Server A, but user already finished watching it on Server B, skip it!
    if (row.kind === 'next_up' && watchedMediaIds.has(mediaId)) {
      continue;
    }
    if (seenGroup.has(groupKey)) continue;
    seenGroup.add(groupKey);
    result.push({
      ...row,
      posterUrl: row.posterPath ? `/api/posters/${row.posterPath}` : null,
      backdropUrl: row.backdropPath ? `/api/posters/${row.backdropPath}` : null,
    });
    if (result.length >= 24) break;
  }

  return result;
}

export function createDashboardRouter(database: AppDatabase, config: AppConfig): Router {
  const router = Router();

  // Safe local poster serving (authenticated)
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
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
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

    // Last 365 days heatmap data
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

    const recentRows = database.db
      .prepare(`
        SELECT we.id, we.watched_at as watchedAt, we.date_known as dateKnown,
               we.runtime_minutes as runtimeMinutes, we.server_name as serverName,
               we.library_name as libraryName, we.source,
               m.media_type as mediaType, m.title, m.series_title as seriesTitle,
               m.season_number as seasonNumber, m.episode_number as episodeNumber,
               m.year, m.poster_path as posterPath, m.backdrop_path as backdropPath
        FROM watch_events we
        LEFT JOIN emby_libraries el ON el.id = we.library_db_id
        JOIN media_items m ON m.id = we.media_item_id
        WHERE we.user_id = ? AND we.deleted_at IS NULL AND we.date_known = 1 AND ${VISIBLE_LIBRARY_CLAUSE}
        ORDER BY we.watched_at DESC, we.id DESC
        LIMIT 16
      `)
      .all(userId)
      .map((r) => {
        const row = r as Record<string, unknown>;
        return {
          ...row,
          localDate: toLocalDayKey(String(row.watchedAt), tzOffset),
          posterUrl: row.posterPath ? `/api/posters/${row.posterPath}` : null,
          backdropUrl: row.backdropPath ? `/api/posters/${row.backdropPath}` : null,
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
    const includeUndated = req.query.includeUndated === 'true';
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(10, Number(req.query.limit || 48)));
    const offset = (page - 1) * limit;

    const conditions = [
      'we.user_id = ?',
      'we.deleted_at IS NULL',
      VISIBLE_LIBRARY_CLAUSE,
    ];
    const params: (string | number)[] = [userId];

    if (!includeUndated || dateFilter) {
      conditions.push('we.date_known = 1');
    }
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

    // Build calendar counts across all matching dated rows (for the weekly date strip!)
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

    // Apply optional single-day filter (computed in user's timezone)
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

    const items = database.db
      .prepare(`
        SELECT we.id, we.watched_at as watchedAt, we.date_known as dateKnown,
               we.runtime_minutes as runtimeMinutes, we.server_id as serverId,
               we.server_name as serverName, we.library_name as libraryName, we.source,
               m.media_type as mediaType, m.title, m.series_title as seriesTitle,
               m.season_number as seasonNumber, m.episode_number as episodeNumber,
               m.year, m.poster_path as posterPath, m.backdrop_path as backdropPath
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
        return {
          ...row,
          localDate: Number(row.dateKnown) === 1 ? toLocalDayKey(String(row.watchedAt), tzOffset) : null,
          posterUrl: row.posterPath ? `/api/posters/${row.posterPath}` : null,
          backdropUrl: row.backdropPath ? `/api/posters/${row.backdropPath}` : null,
        };
      });

    res.json({
      total: countRow.total,
      page,
      limit,
      items,
      calendarCounts,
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
               m.media_type as mediaType, m.canonical_key as canonicalKey,
               m.series_canonical_key as seriesCanonicalKey,
               m.title, m.series_title as seriesTitle, m.genres_json as genresJson,
               m.poster_path as posterPath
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
      mediaType: 'movie' | 'episode';
      canonicalKey: string;
      seriesCanonicalKey: string | null;
      title: string;
      seriesTitle: string | null;
      genresJson: string;
      posterPath: string | null;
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
    const uniqueMovies = new Set<string>();
    const uniqueShows = new Set<string>();
    const dayMap = new Map<string, { count: number; minutes: number }>();
    const monthMap = new Map<string, { watches: number; minutes: number; movies: number; episodes: number }>();
    const genreMap = new Map<string, { count: number; minutes: number }>();
    const serverMap = new Map<string, { count: number; minutes: number }>();
    const showMap = new Map<
      string,
      { seriesTitle: string; episodes: number; minutes: number; posterUrl: string | null }
    >();

    for (const r of filtered) {
      const mins = r.runtimeMinutes || 0;
      totalMinutes += mins;

      if (r.mediaType === 'movie') {
        movieCount++;
        uniqueMovies.add(r.canonicalKey);
      } else {
        episodeCount++;
        const skey = r.seriesCanonicalKey || r.seriesTitle || r.title;
        uniqueShows.add(skey);
        const curShow = showMap.get(skey) || {
          seriesTitle: r.seriesTitle || r.title,
          episodes: 0,
          minutes: 0,
          posterUrl: r.posterPath ? `/api/posters/${r.posterPath}` : null,
        };
        curShow.episodes++;
        curShow.minutes += mins;
        if (!curShow.posterUrl && r.posterPath) curShow.posterUrl = `/api/posters/${r.posterPath}`;
        showMap.set(skey, curShow);
      }

      const srvName = r.serverName || '未知服务器';
      const curSrv = serverMap.get(srvName) || { count: 0, minutes: 0 };
      curSrv.count++;
      curSrv.minutes += mins;
      serverMap.set(srvName, curSrv);

      try {
        const genres = JSON.parse(r.genresJson || '[]') as string[];
        for (const g of genres) {
          if (!g) continue;
          const curG = genreMap.get(g) || { count: 0, minutes: 0 };
          curG.count++;
          curG.minutes += mins;
          genreMap.set(g, curG);
        }
      } catch {
        // Ignore malformed JSON
      }

      if (r.localDate) {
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
      }
    }

    const availableYears = Array.from(yearsSet).sort((a, b) => b.localeCompare(a));
    const heatmap = Array.from(dayMap.entries())
      .map(([date, info]) => ({ date, count: info.count, minutes: info.minutes }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const monthly = Array.from(monthMap.entries())
      .map(([month, info]) => ({ month, ...info }))
      .sort((a, b) => a.month.localeCompare(b.month))
      .slice(-12);

    const genres = Array.from(genreMap.entries())
      .map(([name, info]) => ({ name, ...info }))
      .sort((a, b) => b.minutes - a.minutes)
      .slice(0, 12);

    const servers = Array.from(serverMap.entries())
      .map(([name, info]) => ({ name, ...info }))
      .sort((a, b) => b.count - a.count);

    const topShows = Array.from(showMap.values())
      .sort((a, b) => b.episodes - a.episodes || b.minutes - a.minutes)
      .slice(0, 10);

    res.json({
      year: yearParam,
      availableYears,
      totals: {
        totalMinutes,
        totalWatches: filtered.length,
        movieCount,
        episodeCount,
        uniqueMovies: uniqueMovies.size,
        uniqueShows: uniqueShows.size,
        activeDays: dayMap.size,
      },
      heatmap,
      monthly,
      genres,
      servers,
      topShows,
      libraries: getUserLibrariesFlat(database, userId),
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
      res.setHeader('Content-Disposition', `attachment; filename="embylog-history-${dateStamp}.csv"`);
      res.send('\uFEFF' + lines.join('\r\n'));
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="embylog-history-${dateStamp}.json"`);
    res.send(JSON.stringify({ exportedAt: new Date().toISOString(), count: rows.length, items: rows }, null, 2));
  });

  return router;
}
