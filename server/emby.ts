export interface EmbyAuthResult {
  accessToken: string;
  userId: string;
  username: string;
  serverName: string;
}

export interface EmbyUserSummary {
  Id: string;
  Name: string;
  HasPassword?: boolean;
}

export interface EmbyLibraryView {
  Id: string;
  Name: string;
  CollectionType?: string;
}

export interface EmbyItem {
  Id: string;
  Name: string;
  Type: string; // 'Movie' | 'Episode' | 'Series'
  ProductionYear?: number;
  DateCreated?: string;
  RunTimeTicks?: number;
  Overview?: string;
  Genres?: string[];
  ProviderIds?: Record<string, string>;
  SeriesId?: string;
  SeriesName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  ImageTags?: Record<string, string>;
  SeriesPrimaryImageTag?: string;
  BackdropImageTags?: string[];
  UserData?: {
    Played?: boolean;
    PlayCount?: number;
    LastPlayedDate?: string;
    PlaybackPositionTicks?: number;
    PlayedPercentage?: number;
  };
}

const CLIENT_HEADER =
  'MediaBrowser Client="EmbyTracktv", Device="DockerServer", DeviceId="embytracktv-server-v1", Version="1.2.0"';

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('Emby 服务器地址必须以 http:// 或 https:// 开头');
  }
  return trimmed;
}

async function embyFetch<T>(
  baseUrl: string,
  endpoint: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const url = `${normalizeBaseUrl(baseUrl)}${endpoint}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Emby-Authorization': CLIENT_HEADER,
  };
  if (options.token) {
    headers['X-Emby-Token'] = options.token;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000);
  try {
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Emby API 错误 (${res.status}): ${text.slice(0, 200) || res.statusText}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function authenticateEmbyByName(
  baseUrl: string,
  username: string,
  password: string,
): Promise<EmbyAuthResult> {
  const normalized = normalizeBaseUrl(baseUrl);
  const data = await embyFetch<{
    AccessToken: string;
    User: { Id: string; Name: string };
    ServerId?: string;
  }>(normalized, '/emby/Users/AuthenticateByName', {
    method: 'POST',
    body: { Username: username, Pw: password },
  });

  if (!data.AccessToken || !data.User?.Id) {
    throw new Error('Emby 登录失败：未返回有效 Token');
  }

  let serverName = new URL(normalized).host;
  try {
    const info = await embyFetch<{ ServerName?: string }>(normalized, '/emby/System/Info/Public', {
      timeoutMs: 8000,
    });
    if (info.ServerName) serverName = info.ServerName;
  } catch {
    // Fallback to hostname
  }

  return {
    accessToken: data.AccessToken,
    userId: data.User.Id,
    username: data.User.Name || username,
    serverName,
  };
}

export async function listEmbyUsersByApiKey(
  baseUrl: string,
  apiKey: string,
): Promise<{ serverName: string; users: EmbyUserSummary[] }> {
  const normalized = normalizeBaseUrl(baseUrl);
  const users = await embyFetch<EmbyUserSummary[]>(normalized, '/emby/Users', {
    token: apiKey,
  });
  let serverName = new URL(normalized).host;
  try {
    const info = await embyFetch<{ ServerName?: string }>(normalized, '/emby/System/Info/Public', {
      timeoutMs: 8000,
    });
    if (info.ServerName) serverName = info.ServerName;
  } catch {
    // Fallback
  }
  return { serverName, users: Array.isArray(users) ? users : [] };
}

export async function getEmbyUserViews(
  baseUrl: string,
  token: string,
  userId: string,
): Promise<EmbyLibraryView[]> {
  const res = await embyFetch<{ Items?: EmbyLibraryView[] }>(
    baseUrl,
    `/emby/Users/${encodeURIComponent(userId)}/Views`,
    { token },
  );
  return res.Items || [];
}

export async function getLibrarySeriesMap(
  baseUrl: string,
  token: string,
  userId: string,
  libraryId: string,
): Promise<Map<string, EmbyItem>> {
  const map = new Map<string, EmbyItem>();
  let startIndex = 0;
  const limit = 250;

  while (true) {
    const params = new URLSearchParams({
      ParentId: libraryId,
      Recursive: 'true',
      IncludeItemTypes: 'Series',
      Fields: 'ProviderIds,Genres,ProductionYear,Overview,ImageTags,BackdropImageTags',
      StartIndex: String(startIndex),
      Limit: String(limit),
    });
    const res = await embyFetch<{ Items?: EmbyItem[]; TotalRecordCount?: number }>(
      baseUrl,
      `/emby/Users/${encodeURIComponent(userId)}/Items?${params.toString()}`,
      { token, timeoutMs: 30_000 },
    );
    const items = res.Items || [];
    for (const item of items) {
      map.set(item.Id, item);
    }
    if (items.length < limit || startIndex + items.length >= (res.TotalRecordCount ?? 0)) {
      break;
    }
    startIndex += limit;
  }
  return map;
}

export async function getPlayedItemsInLibrary(
  baseUrl: string,
  token: string,
  userId: string,
  libraryId: string,
  maxItems?: number,
): Promise<EmbyItem[]> {
  const results: EmbyItem[] = [];
  let startIndex = 0;
  const pageSize = maxItems ? Math.min(maxItems, 250) : 250;

  while (true) {
    const params = new URLSearchParams({
      ParentId: libraryId,
      Recursive: 'true',
      IncludeItemTypes: 'Movie,Episode',
      Filters: 'IsPlayed',
      SortBy: 'DatePlayed',
      SortOrder: 'Descending',
      Fields: 'ProviderIds,Genres,Overview,RunTimeTicks,ProductionYear,ImageTags,BackdropImageTags',
      StartIndex: String(startIndex),
      Limit: String(pageSize),
    });
    const res = await embyFetch<{ Items?: EmbyItem[]; TotalRecordCount?: number }>(
      baseUrl,
      `/emby/Users/${encodeURIComponent(userId)}/Items?${params.toString()}`,
      { token, timeoutMs: 30_000 },
    );
    const items = res.Items || [];
    results.push(...items);
    if (maxItems && results.length >= maxItems) {
      return results.slice(0, maxItems);
    }
    if (items.length < pageSize || startIndex + items.length >= (res.TotalRecordCount ?? 0)) {
      break;
    }
    startIndex += pageSize;
  }
  return results;
}

// Global Resume order (exact same endpoint as nas-tools-new!) for authoritative cross-library ordering
export async function getGlobalResumeItems(
  baseUrl: string,
  token: string,
  userId: string,
  limit = 36,
): Promise<EmbyItem[]> {
  const params = new URLSearchParams({
    MediaTypes: 'Video',
    Limit: String(limit),
    Fields: 'ProviderIds,Genres,Overview,RunTimeTicks,ProductionYear,ImageTags,BackdropImageTags',
  });
  const res = await embyFetch<{ Items?: EmbyItem[] }>(
    baseUrl,
    `/emby/Users/${encodeURIComponent(userId)}/Items/Resume?${params.toString()}`,
    { token, timeoutMs: 20_000 },
  );
  return res.Items || [];
}

export async function getResumeItemsInLibrary(
  baseUrl: string,
  token: string,
  userId: string,
  libraryId: string,
): Promise<EmbyItem[]> {
  const params = new URLSearchParams({
    ParentId: libraryId,
    MediaTypes: 'Video',
    Limit: '24',
    Fields: 'ProviderIds,Genres,Overview,RunTimeTicks,ProductionYear,ImageTags,BackdropImageTags',
  });
  const res = await embyFetch<{ Items?: EmbyItem[] }>(
    baseUrl,
    `/emby/Users/${encodeURIComponent(userId)}/Items/Resume?${params.toString()}`,
    { token, timeoutMs: 20_000 },
  );
  return res.Items || [];
}

export async function getGlobalNextUp(
  baseUrl: string,
  token: string,
  userId: string,
  limit = 36,
): Promise<EmbyItem[]> {
  const params = new URLSearchParams({
    UserId: userId,
    Limit: String(limit),
    Fields: 'ProviderIds,Genres,Overview,RunTimeTicks,ProductionYear,ImageTags,BackdropImageTags',
  });
  const res = await embyFetch<{ Items?: EmbyItem[] }>(
    baseUrl,
    `/emby/Shows/NextUp?${params.toString()}`,
    { token, timeoutMs: 20_000 },
  );
  return res.Items || [];
}

export async function getNextUpInLibrary(
  baseUrl: string,
  token: string,
  userId: string,
  libraryId: string,
): Promise<EmbyItem[]> {
  const params = new URLSearchParams({
    UserId: userId,
    ParentId: libraryId,
    Limit: '24',
    Fields: 'ProviderIds,Genres,Overview,RunTimeTicks,ProductionYear,ImageTags,BackdropImageTags',
  });
  const res = await embyFetch<{ Items?: EmbyItem[] }>(
    baseUrl,
    `/emby/Shows/NextUp?${params.toString()}`,
    { token, timeoutMs: 20_000 },
  );
  return res.Items || [];
}

// Emby Latest added items per library (inspired by nas-tools-new get_latest)
export async function getLatestItemsInLibrary(
  baseUrl: string,
  token: string,
  userId: string,
  libraryId: string,
  limit = 16,
): Promise<EmbyItem[]> {
  const params = new URLSearchParams({
    ParentId: libraryId,
    Limit: String(limit),
    IncludeItemTypes: 'Movie,Series',
    Fields: 'ProviderIds,ProductionYear,DateCreated,RunTimeTicks,ImageTags,BackdropImageTags',
  });
  const res = await embyFetch<EmbyItem[]>(
    baseUrl,
    `/emby/Users/${encodeURIComponent(userId)}/Items/Latest?${params.toString()}`,
    { token, timeoutMs: 20_000 },
  );
  return Array.isArray(res) ? res : [];
}

export async function downloadEmbyImage(
  baseUrl: string,
  token: string,
  itemId: string,
  imageType: 'Primary' | 'Backdrop' = 'Primary',
  maxWidth = 400,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const url = `${normalizeBaseUrl(baseUrl)}/emby/Items/${encodeURIComponent(itemId)}/Images/${imageType}?maxWidth=${maxWidth}&quality=85`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(url, {
      headers: {
        'X-Emby-Token': token,
        'X-Emby-Authorization': CLIENT_HEADER,
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0) return null;
    return {
      buffer: Buffer.from(arrayBuf),
      contentType: res.headers.get('content-type') || 'image/jpeg',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
