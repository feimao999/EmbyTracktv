export interface UserIdentityInfo {
  provider: string;
  email: string | null;
  displayName: string | null;
  createdAt: string;
}

export interface AvailableOidcProvider {
  id: 'authentik' | 'google';
  name: string;
  enabled: boolean;
}

export interface UserProfile {
  id: number;
  username: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  authProvider: string;
  isAdmin: boolean;
  createdAt?: string;
  identities?: UserIdentityInfo[];
}

export interface AdminOidcAuthentik {
  name: string;
  issuer: string;
  clientId: string;
  hasClientSecret: boolean;
  scopes: string;
  enabled: boolean;
  allowRegister: boolean;
  callbackUrl: string;
}

export interface AdminOidcGoogle {
  name: string;
  clientId: string;
  hasClientSecret: boolean;
  enabled: boolean;
  allowRegister: boolean;
  callbackUrl: string;
}

export interface ImageCacheStats {
  fileCount: number;
  totalBytes: number;
  ttlDays: number;
  maxMb: number;
  lastCleanupAt: string | null;
}

export type ImageSourcePriority = 'tmdb_first' | 'emby_first';

export interface AdminTmdbSettings {
  hasApiKey: boolean;
  keySource: 'db' | 'env' | 'none';
  imageSourcePriority: ImageSourcePriority;
}

export interface AdminSettings {
  localAuthEnabled: boolean;
  syncIntervalMinutes: number;
  imageCacheTtlDays?: number;
  imageCacheMaxMb?: number;
  tmdb?: AdminTmdbSettings;
  publicUrl: string;
  authentik: AdminOidcAuthentik;
  google: AdminOidcGoogle;
}

export interface AuthProvidersInfo {
  version?: string;
  repoUrl?: string;
  hasUsers: boolean;
  localAuthEnabled: boolean;
  canRegisterAdmin: boolean;
  oidcProviders: Array<{ id: 'authentik' | 'google'; name: string; allowRegister: boolean }>;
}

export interface LibraryInfo {
  id: number;
  serverId?: number;
  serverName?: string;
  embyLibraryId?: string;
  name: string;
  collectionType: string;
  syncEnabled: boolean;
  isVisible: boolean;
}

export interface EmbyServerInfo {
  id: number;
  name: string;
  baseUrl: string;
  authMode: 'user_token' | 'api_key';
  embyUserId: string;
  embyUsername: string;
  importHistory: boolean;
  initialSyncDone: boolean;
  enabled: boolean;
  syncing?: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastSyncError: string | null;
  libraries: LibraryInfo[];
}

export interface UpNextItem {
  id: number;
  kind: 'resume' | 'next_up';
  progressPercent: number;
  lastActivityAt: string | null;
  serverId: number;
  serverName: string;
  libraryId: number;
  libraryName: string;
  mediaId: number;
  mediaType: 'movie' | 'episode';
  title: string;
  seriesTitle: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  year: number | null;
  runtimeMinutes: number;
  posterUrl: string | null;
  backdropUrl?: string | null;
}

export interface LatestItem {
  id: number;
  mediaType: 'movie' | 'series' | 'episode';
  title: string;
  year: number | null;
  runtimeMinutes: number;
  dateAdded: string | null;
  serverId: number;
  serverName: string;
  libraryId: number;
  libraryName: string;
  posterUrl: string | null;
}

export interface WatchEventItem {
  id: number;
  watchedAt: string;
  localDate: string | null;
  dateKnown: number;
  runtimeMinutes: number;
  serverId?: number | null;
  serverName: string;
  libraryName: string;
  source: string;
  mediaType: 'movie' | 'episode';
  title: string;
  seriesTitle: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  year: number | null;
  posterUrl: string | null;
  backdropUrl: string | null;
}

export interface HeatmapPoint {
  date: string;
  count: number;
  minutes: number;
}

export interface DashboardData {
  summary: {
    totalMinutes: number;
    totalWatches: number;
    movieCount: number;
    episodeCount: number;
    uniqueShowsCount: number;
    activeDays365: number;
    currentStreakDays: number;
  };
  upNext: UpNextItem[];
  latest: LatestItem[];
  recentHistory: WatchEventItem[];
  heatmap: HeatmapPoint[];
  libraries: LibraryInfo[];
  servers: Array<{
    id: number;
    name: string;
    enabled: number;
    lastSyncAt: string | null;
    lastSyncStatus: string | null;
    lastSyncError: string | null;
  }>;
}

export interface HistoryResponse {
  total: number;
  page: number;
  limit: number;
  items: WatchEventItem[];
  calendarCounts: HeatmapPoint[];
  availableYears?: string[];
  libraries: LibraryInfo[];
}

export interface TopShowStat {
  seriesTitle: string;
  episodes: number;
  minutes: number;
  posterUrl: string | null;
}

export interface MonthlyShowRecord {
  key: string;
  seriesTitle: string;
  posterUrl: string | null;
  episodes: number;
  minutes: number;
  activeDays: number;
  lastWatchedDate: string;
  episodeRange: string | null;
}

export interface MonthlyMovieRecord {
  key: string;
  title: string;
  year: number | null;
  posterUrl: string | null;
  watches: number;
  minutes: number;
  activeDays: number;
  lastWatchedDate: string;
}

export interface MonthlyStatsDetailResponse {
  month: string;
  summary: {
    totalWatches: number;
    totalMinutes: number;
    activeDays: number;
    showCount: number;
    episodeCount: number;
    movieCount: number;
    uniqueMovies: number;
  };
  shows: MonthlyShowRecord[];
  movies: MonthlyMovieRecord[];
}

export interface StatsResponse {
  year: string;
  availableYears: string[];
  availableMonths: string[];
  totals: {
    totalMinutes: number;
    totalWatches: number;
    movieCount: number;
    episodeCount: number;
    uniqueMovies: number;
    uniqueShows: number;
    activeDays: number;
  };
  highlights: {
    longestStreak: { days: number; startDate: string | null; endDate: string | null };
    currentStreak: number;
    bingeDay: { date: string; count: number; minutes: number } | null;
    avgItemsPerActiveDay: number;
    avgMinutesPerActiveDay: number;
    rewatchCount: number;
  };
  monthly: Array<{ month: string; watches: number; minutes: number; movies: number; episodes: number }>;
  weekdays: Array<{ index: number; label: string; count: number; minutes: number }>;
  hours: Array<{ hour: number; count: number; minutes: number }>;
  peakHourRange: string | null;
  decades: Array<{ label: string; count: number; minutes: number }>;
  topShows: TopShowStat[];
  topShowsByEpisodes: TopShowStat[];
  topShowsByMinutes: TopShowStat[];
  libraries: LibraryInfo[];
}

export function getLocalTzOffset(): number {
  return -new Date().getTimezoneOffset();
}

export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes || 0));
  if (m < 60) return `${m} 分钟`;
  const hours = Math.floor(m / 60);
  const rem = m % 60;
  if (hours < 24) return rem > 0 ? `${hours} 小时 ${rem} 分` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${days} 天 ${remH} 小时` : `${days} 天`;
}

export function formatEpisodeCode(season: number | null, episode: number | null): string {
  if (season === null && episode === null) return '';
  const s = String(season ?? 0).padStart(2, '0');
  const e = String(episode ?? 0).padStart(2, '0');
  return `S${s}E${e}`;
}

export function formatEpisodeCn(season: number | null, episode: number | null): string {
  if (season === null && episode === null) return '';
  return `第${season ?? 0}季 · 第${episode ?? 0}集`;
}

export function formatTimeShort(iso: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '从未';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

let onUnauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    if (res.status === 401 && url !== '/api/auth/login' && url !== '/api/auth/me') {
      onUnauthorizedHandler?.();
    }
    let msg = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // Ignore parse error
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  getProviders: () => apiFetch<AuthProvidersInfo>('/api/auth/providers'),
  getMe: () =>
    apiFetch<{
      version: string;
      repoUrl: string;
      user: UserProfile;
      availableOidcProviders?: AvailableOidcProvider[];
      adminSettings?: AdminSettings;
    }>('/api/auth/me'),
  login: (username: string, password: string) =>
    apiFetch<{ user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  register: (username: string, password: string, displayName?: string) =>
    apiFetch<{ user: UserProfile }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, displayName }),
    }),
  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  updatePreferences: (payload: { displayName?: string }) =>
    apiFetch<{ user: UserProfile }>('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  unlinkIdentity: (provider: 'authentik' | 'google') =>
    apiFetch<{ user: UserProfile }>(`/api/auth/identities/${provider}`, {
      method: 'DELETE',
    }),
  updateAdminSettings: (payload: {
    syncIntervalMinutes?: number;
    imageCacheTtlDays?: number;
    tmdb?: {
      apiKey?: string;
      clearApiKey?: boolean;
      imageSourcePriority?: ImageSourcePriority;
    };
    authentik?: Partial<AdminOidcAuthentik> & { clientSecret?: string };
    google?: Partial<AdminOidcGoogle> & { clientSecret?: string };
  }) =>
    apiFetch<AdminSettings>('/api/auth/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  testTmdbApiKey: (apiKey?: string) =>
    apiFetch<{ ok: boolean }>('/api/auth/admin/tmdb/test', {
      method: 'POST',
      body: JSON.stringify({ apiKey }),
    }),
  getAdminImageCache: () => apiFetch<ImageCacheStats>('/api/auth/admin/image-cache'),
  clearAdminImageCache: () =>
    apiFetch<{
      ok: boolean;
      deletedCount: number;
      deletedBytes: number;
      remainingCount: number;
      remainingBytes: number;
      stats: ImageCacheStats;
    }>('/api/auth/admin/image-cache', { method: 'DELETE' }),
  getAdminUsers: () => apiFetch<{ users: UserProfile[] }>('/api/auth/admin/users'),
  updateAdminUser: (id: number, isAdmin: boolean) =>
    apiFetch<{ user: UserProfile }>(`/api/auth/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isAdmin }),
    }),
  deleteAdminUser: (id: number) =>
    apiFetch<{ ok: boolean; deletedWatchEvents: number; deletedServers: number }>(
      `/api/auth/admin/users/${id}`,
      { method: 'DELETE' },
    ),

  getServers: () => apiFetch<{ servers: EmbyServerInfo[] }>('/api/servers'),
  getSyncStatus: () => apiFetch<{ syncing: boolean; syncingServerIds: number[] }>('/api/servers/sync-status'),
  probeApiKey: (baseUrl: string, apiKey: string) =>
    apiFetch<{ serverName: string; users: Array<{ id: string; name: string }> }>(
      '/api/servers/probe-api-key',
      { method: 'POST', body: JSON.stringify({ baseUrl, apiKey }) },
    ),
  addServer: (payload: Record<string, unknown>) =>
    apiFetch<{ server: EmbyServerInfo }>('/api/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateServer: (
    id: number,
    payload: {
      name?: string;
      enabled?: boolean;
      baseUrl?: string;
      authMode?: 'user_token' | 'api_key';
      username?: string;
      password?: string;
      apiKey?: string;
      embyUserId?: string;
      embyUsername?: string;
    },
  ) =>
    apiFetch<{ server: EmbyServerInfo }>(`/api/servers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteServer: (id: number, keepHistory: boolean) =>
    apiFetch<{ ok: boolean }>(`/api/servers/${id}?keepHistory=${keepHistory ? 'true' : 'false'}`, {
      method: 'DELETE',
    }),
  refreshLibraries: (id: number) =>
    apiFetch<{ server: EmbyServerInfo }>(`/api/servers/${id}/refresh-libraries`, { method: 'POST' }),
  updateLibrary: (serverId: number, libId: number, payload: { syncEnabled?: boolean; isVisible?: boolean }) =>
    apiFetch<{ library: LibraryInfo }>(`/api/servers/${serverId}/libraries/${libId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  syncServer: (id: number, full = false) =>
    apiFetch<{ started: boolean; syncing: boolean }>(`/api/servers/${id}/sync${full ? '?full=true' : ''}`, {
      method: 'POST',
    }),
  syncAll: () =>
    apiFetch<{ started: boolean; syncing: boolean }>('/api/servers/sync-all', {
      method: 'POST',
    }),

  getDashboard: () => apiFetch<DashboardData>(`/api/dashboard?tzOffset=${getLocalTzOffset()}`),
  getHistory: (params: {
    q?: string;
    type?: string;
    serverId?: string;
    date?: string;
    page?: number;
  }) => {
    const sp = new URLSearchParams({ tzOffset: String(getLocalTzOffset()) });
    if (params.q) sp.set('q', params.q);
    if (params.type && params.type !== 'all') sp.set('type', params.type);
    if (params.serverId) sp.set('serverId', params.serverId);
    if (params.date) sp.set('date', params.date);
    if (params.page) sp.set('page', String(params.page));
    return apiFetch<HistoryResponse>(`/api/history?${sp.toString()}`);
  },
  deleteHistory: (id: number) => apiFetch<{ ok: boolean }>(`/api/history/${id}`, { method: 'DELETE' }),
  getStats: (year: string) =>
    apiFetch<StatsResponse>(`/api/stats?year=${encodeURIComponent(year)}&tzOffset=${getLocalTzOffset()}`),
  getMonthlyStats: (month: string) =>
    apiFetch<MonthlyStatsDetailResponse>(
      `/api/stats/month?month=${encodeURIComponent(month)}&tzOffset=${getLocalTzOffset()}`,
    ),
};
