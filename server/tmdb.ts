import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './crypto.js';

export interface TmdbEnrichment {
  title?: string;
  overview?: string;
  genres?: string[];
  posterFile?: string;
  backdropFile?: string;
}

export interface TmdbDownloadedImage {
  buffer: Buffer;
  contentType: string;
  cacheKey: string;
}

interface TmdbMediaDetails {
  title?: string;
  name?: string;
  overview?: string;
  genres?: Array<{ name: string }>;
  poster_path?: string | null;
  backdrop_path?: string | null;
}

interface TmdbEpisodeDetails {
  still_path?: string | null;
}

interface CachedEntry<T> {
  value: T;
  expiresAt: number;
}

const META_CACHE_TTL_MS = 10 * 60 * 1000;
const META_CACHE_MAX_ENTRIES = 300;
const metaCache = new Map<string, CachedEntry<TmdbMediaDetails | null>>();

export function clearTmdbMetadataCache(): void {
  metaCache.clear();
}

function getTmdbApiBase(): string {
  return (process.env.TMDB_API_BASE_URL || 'https://api.themoviedb.org/3').replace(/\/+$/, '');
}

function getTmdbImageBase(): string {
  return (process.env.TMDB_IMAGE_BASE_URL || 'https://image.tmdb.org/t/p').replace(/\/+$/, '');
}

function isBearerToken(apiKey: string): boolean {
  return apiKey.length > 60 && apiKey.includes('.');
}

function buildTmdbUrl(pathname: string, apiKey: string, query: Record<string, string> = {}): {
  url: string;
  headers: Record<string, string>;
} {
  const params = new URLSearchParams(query);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (isBearerToken(apiKey)) {
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    params.set('api_key', apiKey);
  }
  const qs = params.toString();
  const url = `${getTmdbApiBase()}${pathname}${qs ? `?${qs}` : ''}`;
  return { url, headers };
}

async function tmdbGetJson<T>(
  pathname: string,
  apiKey: string,
  query: Record<string, string> = {},
  timeoutMs = 10_000,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const { url, headers } = buildTmdbUrl(pathname, apiKey, query);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function downloadImageFromPath(
  imagePath: string,
  size: 'w342' | 'w500' | 'w780',
  cacheKey: string,
  timeoutMs = 12_000,
): Promise<TmdbDownloadedImage | null> {
  const cleanPath = imagePath.startsWith('/') ? imagePath : `/${imagePath}`;
  const url = `${getTmdbImageBase()}/${size}${cleanPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength === 0) return null;
    return {
      buffer: buf,
      contentType: res.headers.get('content-type') || 'image/jpeg',
      cacheKey,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getCachedDetails(key: string): TmdbMediaDetails | null | undefined {
  const entry = metaCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    metaCache.delete(key);
    return undefined;
  }
  return entry.value;
}

function setCachedDetails(key: string, value: TmdbMediaDetails | null): void {
  if (metaCache.size >= META_CACHE_MAX_ENTRIES) {
    const firstKey = metaCache.keys().next().value;
    if (firstKey !== undefined) metaCache.delete(firstKey);
  }
  metaCache.set(key, { value, expiresAt: Date.now() + META_CACHE_TTL_MS });
}

async function fetchMediaDetails(
  apiKey: string,
  mediaType: 'movie' | 'tv',
  tmdbId: string,
): Promise<TmdbMediaDetails | null> {
  const cacheKey = `${mediaType}:${tmdbId}`;
  const cached = getCachedDetails(cacheKey);
  if (cached !== undefined) return cached;

  const zh = await tmdbGetJson<TmdbMediaDetails>(
    `/${mediaType}/${encodeURIComponent(tmdbId)}`,
    apiKey,
    { language: 'zh-CN' },
  );
  if (!zh.ok || !zh.data) {
    setCachedDetails(cacheKey, null);
    return null;
  }

  let details = zh.data;
  // If zh-CN response is missing poster or backdrop, fallback to default language metadata
  if (!details.poster_path || !details.backdrop_path) {
    const fallback = await tmdbGetJson<TmdbMediaDetails>(
      `/${mediaType}/${encodeURIComponent(tmdbId)}`,
      apiKey,
    );
    if (fallback.ok && fallback.data) {
      details = {
        ...details,
        poster_path: details.poster_path || fallback.data.poster_path,
        backdrop_path: details.backdrop_path || fallback.data.backdrop_path,
      };
    }
  }

  setCachedDetails(cacheKey, details);
  return details;
}

export function extFromContentType(ct: string): string {
  if (ct.includes('png')) return '.png';
  if (ct.includes('webp')) return '.webp';
  return '.jpg';
}

export function savePosterToDisk(
  posterDir: string,
  cacheKey: string,
  buffer: Buffer,
  contentType: string,
): string {
  const hash = sha256Hex(cacheKey).slice(0, 24);
  const ext = extFromContentType(contentType);
  const filename = `${hash}${ext}`;
  const fullPath = path.join(posterDir, filename);
  if (!fs.existsSync(fullPath)) {
    fs.writeFileSync(fullPath, buffer);
  }
  return filename;
}

export async function testTmdbApiKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  const trimmed = apiKey.trim();
  if (!trimmed) return { ok: false, error: '请先填写 TMDB API Key 或 Read Access Token' };

  const res = await tmdbGetJson<{ images?: unknown }>('/configuration', trimmed, {}, 8_000);
  if (res.ok && res.data) {
    return { ok: true };
  }
  if (res.status === 401) {
    return { ok: false, error: 'TMDB 认证失败（401），请检查 API Key 或 Read Access Token 是否正确' };
  }
  if (res.status === 0) {
    return { ok: false, error: '无法连接 TMDB API（网络超时或受限），请检查服务器网络环境' };
  }
  return { ok: false, error: `TMDB API 返回异常状态 (${res.status})` };
}

export async function resolveTmdbId(
  apiKey: string,
  mediaType: 'movie' | 'tv',
  lookup: {
    imdbId?: string | null;
    tvdbId?: string | null;
    title?: string | null;
    year?: number | null;
  },
): Promise<string | null> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) return null;

  const resultKey = mediaType === 'movie' ? 'movie_results' : 'tv_results';

  if (lookup.imdbId) {
    const res = await tmdbGetJson<Record<string, Array<{ id: number }>>>(
      `/find/${encodeURIComponent(lookup.imdbId)}`,
      trimmedKey,
      { external_source: 'imdb_id', language: 'zh-CN' },
    );
    const id = res.data?.[resultKey]?.[0]?.id;
    if (id) return String(id);
  }

  if (mediaType === 'tv' && lookup.tvdbId) {
    const res = await tmdbGetJson<Record<string, Array<{ id: number }>>>(
      `/find/${encodeURIComponent(lookup.tvdbId)}`,
      trimmedKey,
      { external_source: 'tvdb_id', language: 'zh-CN' },
    );
    const id = res.data?.tv_results?.[0]?.id;
    if (id) return String(id);
  }

  const title = lookup.title?.trim();
  if (title) {
    const baseQuery: Record<string, string> = { query: title, language: 'zh-CN' };
    if (lookup.year) {
      baseQuery[mediaType === 'movie' ? 'year' : 'first_air_date_year'] = String(lookup.year);
    }
    const firstTry = await tmdbGetJson<{ results?: Array<{ id: number }> }>(
      `/search/${mediaType}`,
      trimmedKey,
      baseQuery,
    );
    const firstId = firstTry.data?.results?.[0]?.id;
    if (firstId) return String(firstId);

    if (lookup.year) {
      const secondTry = await tmdbGetJson<{ results?: Array<{ id: number }> }>(
        `/search/${mediaType}`,
        trimmedKey,
        { query: title, language: 'zh-CN' },
      );
      const secondId = secondTry.data?.results?.[0]?.id;
      if (secondId) return String(secondId);
    }
  }

  return null;
}

export async function downloadTmdbImage(
  apiKey: string,
  params: {
    mediaType: 'movie' | 'tv';
    tmdbId: string;
    kind: 'poster' | 'backdrop';
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    allowPosterForBackdrop?: boolean;
  },
): Promise<TmdbDownloadedImage | null> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey || !params.tmdbId) return null;

  if (params.kind === 'poster') {
    const details = await fetchMediaDetails(trimmedKey, params.mediaType, params.tmdbId);
    if (!details?.poster_path) return null;
    return downloadImageFromPath(
      details.poster_path,
      'w342',
      `tmdb:poster:${params.mediaType}:${params.tmdbId}:${details.poster_path}`,
    );
  }

  // kind === 'backdrop'
  // 1. For TV episodes, try official episode still first
  if (
    params.mediaType === 'tv' &&
    params.seasonNumber !== null &&
    params.seasonNumber !== undefined &&
    params.episodeNumber !== null &&
    params.episodeNumber !== undefined &&
    params.episodeNumber > 0
  ) {
    const epRes = await tmdbGetJson<TmdbEpisodeDetails>(
      `/tv/${encodeURIComponent(params.tmdbId)}/season/${params.seasonNumber}/episode/${params.episodeNumber}`,
      trimmedKey,
      { language: 'zh-CN' },
    );
    const stillPath = epRes.data?.still_path;
    if (stillPath) {
      const stillImg = await downloadImageFromPath(
        stillPath,
        'w780',
        `tmdb:still:${params.tmdbId}:s${params.seasonNumber}:e${params.episodeNumber}:${stillPath}`,
      );
      if (stillImg) return stillImg;
    }
  }

  // 2. Fallback to movie/series backdrop
  const details = await fetchMediaDetails(trimmedKey, params.mediaType, params.tmdbId);
  if (details?.backdrop_path) {
    const bdImg = await downloadImageFromPath(
      details.backdrop_path,
      'w780',
      `tmdb:backdrop:${params.mediaType}:${params.tmdbId}:${details.backdrop_path}`,
    );
    if (bdImg) return bdImg;
  }

  // 3. Optional last-resort poster fallback for backdrop
  if (params.allowPosterForBackdrop && details?.poster_path) {
    return downloadImageFromPath(
      details.poster_path,
      'w500',
      `tmdb:poster-fb:${params.mediaType}:${params.tmdbId}:${details.poster_path}`,
    );
  }

  return null;
}

export async function fetchTmdbMetadata(
  tmdbApiKey: string,
  mediaType: 'movie' | 'tv',
  tmdbId: string,
  posterDir: string,
  options: { needPoster?: boolean; needBackdrop?: boolean } = {},
): Promise<TmdbEnrichment | null> {
  if (!tmdbApiKey || !tmdbId) return null;
  const details = await fetchMediaDetails(tmdbApiKey, mediaType, tmdbId);
  if (!details) return null;

  let posterFile: string | undefined;
  if (options.needPoster !== false) {
    const img = await downloadTmdbImage(tmdbApiKey, { mediaType, tmdbId, kind: 'poster' });
    if (img) {
      posterFile = savePosterToDisk(posterDir, img.cacheKey, img.buffer, img.contentType);
    }
  }

  let backdropFile: string | undefined;
  if (options.needBackdrop !== false) {
    const img = await downloadTmdbImage(tmdbApiKey, { mediaType, tmdbId, kind: 'backdrop' });
    if (img) {
      backdropFile = savePosterToDisk(posterDir, img.cacheKey, img.buffer, img.contentType);
    }
  }

  return {
    title: details.title || details.name,
    overview: details.overview || undefined,
    genres: Array.isArray(details.genres) ? details.genres.map((g) => g.name).filter(Boolean) : undefined,
    posterFile,
    backdropFile,
  };
}
