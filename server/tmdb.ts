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

export async function fetchTmdbMetadata(
  tmdbApiKey: string,
  mediaType: 'movie' | 'tv',
  tmdbId: string,
  posterDir: string,
  options: { needPoster?: boolean; needBackdrop?: boolean } = {},
): Promise<TmdbEnrichment | null> {
  if (!tmdbApiKey || !tmdbId) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const isBearer = tmdbApiKey.length > 60 && tmdbApiKey.includes('.');
    const url = isBearer
      ? `https://api.themoviedb.org/3/${mediaType}/${encodeURIComponent(tmdbId)}?language=zh-CN`
      : `https://api.themoviedb.org/3/${mediaType}/${encodeURIComponent(tmdbId)}?api_key=${encodeURIComponent(tmdbApiKey)}&language=zh-CN`;
    const res = await fetch(url, {
      headers: isBearer ? { Authorization: `Bearer ${tmdbApiKey}` } : {},
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      title?: string;
      name?: string;
      overview?: string;
      genres?: Array<{ name: string }>;
      poster_path?: string;
      backdrop_path?: string;
    };

    let posterFile: string | undefined;
    if (options.needPoster !== false && data.poster_path) {
      const imgRes = await fetch(`https://image.tmdb.org/t/p/w342${data.poster_path}`, {
        signal: controller.signal,
      }).catch(() => null);
      if (imgRes && imgRes.ok) {
        const buf = Buffer.from(await imgRes.arrayBuffer());
        if (buf.byteLength > 0) {
          posterFile = savePosterToDisk(
            posterDir,
            `tmdb:poster:${mediaType}:${tmdbId}:${data.poster_path}`,
            buf,
            imgRes.headers.get('content-type') || 'image/jpeg',
          );
        }
      }
    }

    let backdropFile: string | undefined;
    if (options.needBackdrop !== false && data.backdrop_path) {
      const imgRes = await fetch(`https://image.tmdb.org/t/p/w780${data.backdrop_path}`, {
        signal: controller.signal,
      }).catch(() => null);
      if (imgRes && imgRes.ok) {
        const buf = Buffer.from(await imgRes.arrayBuffer());
        if (buf.byteLength > 0) {
          backdropFile = savePosterToDisk(
            posterDir,
            `tmdb:backdrop:${mediaType}:${tmdbId}:${data.backdrop_path}`,
            buf,
            imgRes.headers.get('content-type') || 'image/jpeg',
          );
        }
      }
    }

    return {
      title: data.title || data.name,
      overview: data.overview || undefined,
      genres: Array.isArray(data.genres) ? data.genres.map((g) => g.name).filter(Boolean) : undefined,
      posterFile,
      backdropFile,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
