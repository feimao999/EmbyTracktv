import { DatabaseSync } from 'node:sqlite';

export interface UserRow {
  id: number;
  username: string;
  email: string | null;
  display_name: string;
  avatar_url: string | null;
  password_hash: string | null;
  auth_provider: string;
  provider_subject: string | null;
  is_admin: number;
  sync_interval_minutes: number;
  tmdb_api_key_enc: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserIdentityRow {
  id: number;
  user_id: number;
  provider: string;
  provider_subject: string;
  email: string | null;
  display_name: string | null;
  created_at: string;
}

export interface EmbyServerRow {
  id: number;
  user_id: number;
  name: string;
  base_url: string;
  auth_mode: 'user_token' | 'api_key';
  emby_user_id: string;
  emby_username: string;
  token_enc: string;
  import_history: number;
  initial_sync_done: number;
  enabled: number;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_sync_error: string | null;
  created_at: string;
}

export interface EmbyLibraryRow {
  id: number;
  server_id: number;
  emby_library_id: string;
  name: string;
  collection_type: string;
  sync_enabled: number;
  is_visible: number;
  created_at: string;
}

export interface MediaItemRow {
  id: number;
  canonical_key: string;
  series_canonical_key: string | null;
  media_type: 'movie' | 'episode';
  title: string;
  series_title: string | null;
  season_number: number | null;
  episode_number: number | null;
  year: number | null;
  runtime_minutes: number;
  genres_json: string;
  overview: string | null;
  tmdb_id: string | null;
  imdb_id: string | null;
  tvdb_id: string | null;
  poster_path: string | null;
  backdrop_path: string | null;
  poster_source_json: string | null;
  backdrop_source_json: string | null;
  tmdb_enriched: number;
  updated_at: string;
}

export class AppDatabase {
  public readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        email TEXT,
        display_name TEXT NOT NULL,
        avatar_url TEXT,
        password_hash TEXT,
        auth_provider TEXT NOT NULL DEFAULT 'local',
        provider_subject TEXT,
        is_admin INTEGER NOT NULL DEFAULT 0,
        sync_interval_minutes INTEGER NOT NULL DEFAULT 10,
        tmdb_api_key_enc TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(auth_provider, provider_subject)
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS user_identities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        provider_subject TEXT NOT NULL,
        email TEXT,
        display_name TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(provider, provider_subject),
        UNIQUE(user_id, provider)
      );

      CREATE TABLE IF NOT EXISTS emby_servers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        auth_mode TEXT NOT NULL DEFAULT 'user_token',
        emby_user_id TEXT NOT NULL,
        emby_username TEXT NOT NULL DEFAULT '',
        token_enc TEXT NOT NULL,
        import_history INTEGER NOT NULL DEFAULT 0,
        initial_sync_done INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_sync_at TEXT,
        last_sync_status TEXT,
        last_sync_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS emby_libraries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server_id INTEGER NOT NULL REFERENCES emby_servers(id) ON DELETE CASCADE,
        emby_library_id TEXT NOT NULL,
        name TEXT NOT NULL,
        collection_type TEXT NOT NULL DEFAULT 'unknown',
        sync_enabled INTEGER NOT NULL DEFAULT 1,
        is_visible INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(server_id, emby_library_id)
      );

      CREATE TABLE IF NOT EXISTS media_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        canonical_key TEXT NOT NULL UNIQUE,
        series_canonical_key TEXT,
        media_type TEXT NOT NULL CHECK(media_type IN ('movie', 'episode')),
        title TEXT NOT NULL,
        series_title TEXT,
        season_number INTEGER,
        episode_number INTEGER,
        year INTEGER,
        runtime_minutes INTEGER NOT NULL DEFAULT 0,
        genres_json TEXT NOT NULL DEFAULT '[]',
        overview TEXT,
        tmdb_id TEXT,
        imdb_id TEXT,
        tvdb_id TEXT,
        poster_path TEXT,
        backdrop_path TEXT,
        poster_source_json TEXT,
        backdrop_source_json TEXT,
        tmdb_enriched INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS server_item_states (
        server_id INTEGER NOT NULL REFERENCES emby_servers(id) ON DELETE CASCADE,
        emby_item_id TEXT NOT NULL,
        library_db_id INTEGER REFERENCES emby_libraries(id) ON DELETE CASCADE,
        media_item_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
        is_played INTEGER NOT NULL DEFAULT 0,
        play_count INTEGER NOT NULL DEFAULT 0,
        last_played_date TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (server_id, emby_item_id)
      );

      CREATE TABLE IF NOT EXISTS watch_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        media_item_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
        server_id INTEGER REFERENCES emby_servers(id) ON DELETE SET NULL,
        server_name TEXT NOT NULL DEFAULT '',
        library_db_id INTEGER REFERENCES emby_libraries(id) ON DELETE SET NULL,
        library_name TEXT NOT NULL DEFAULT '',
        watched_at TEXT NOT NULL,
        date_known INTEGER NOT NULL DEFAULT 1,
        runtime_minutes INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'emby_poll',
        deleted_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS up_next_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        server_id INTEGER NOT NULL REFERENCES emby_servers(id) ON DELETE CASCADE,
        library_db_id INTEGER NOT NULL REFERENCES emby_libraries(id) ON DELETE CASCADE,
        media_item_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('resume', 'next_up')),
        progress_percent REAL NOT NULL DEFAULT 0,
        last_activity_at TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(server_id, library_db_id, media_item_id, kind)
      );

      CREATE TABLE IF NOT EXISTS latest_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        server_id INTEGER NOT NULL REFERENCES emby_servers(id) ON DELETE CASCADE,
        library_db_id INTEGER NOT NULL REFERENCES emby_libraries(id) ON DELETE CASCADE,
        emby_item_id TEXT NOT NULL,
        canonical_key TEXT NOT NULL,
        media_type TEXT NOT NULL CHECK(media_type IN ('movie', 'series', 'episode')),
        title TEXT NOT NULL,
        year INTEGER,
        runtime_minutes INTEGER NOT NULL DEFAULT 0,
        date_added TEXT,
        poster_path TEXT,
        poster_source_json TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(server_id, library_db_id, emby_item_id)
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_user_identities_user ON user_identities(user_id);
      CREATE INDEX IF NOT EXISTS idx_user_identities_email ON user_identities(email);
      CREATE INDEX IF NOT EXISTS idx_servers_user ON emby_servers(user_id);
      CREATE INDEX IF NOT EXISTS idx_libs_server ON emby_libraries(server_id);
      CREATE INDEX IF NOT EXISTS idx_media_series ON media_items(series_canonical_key);
      CREATE INDEX IF NOT EXISTS idx_server_item_states_media ON server_item_states(server_id, media_item_id);
      CREATE INDEX IF NOT EXISTS idx_watch_user_date ON watch_events(user_id, watched_at DESC);
      CREATE INDEX IF NOT EXISTS idx_watch_user_media ON watch_events(user_id, media_item_id);
      CREATE INDEX IF NOT EXISTS idx_upnext_user ON up_next_items(user_id);
      CREATE INDEX IF NOT EXISTS idx_latest_user ON latest_items(user_id);
    `);

    // Backward-compatible upgrades for existing v1.0 / v1.1 SQLite files
    this.ensureColumn('media_items', 'poster_source_json', 'TEXT');
    this.ensureColumn('media_items', 'backdrop_source_json', 'TEXT');

    // Backfill existing Authentik / Google users into user_identities for multi-provider linking
    this.db.exec(`
      INSERT OR IGNORE INTO user_identities (user_id, provider, provider_subject, email, display_name)
      SELECT id, auth_provider, provider_subject, lower(email), display_name
      FROM users
      WHERE auth_provider IN ('authentik', 'google')
        AND provider_subject IS NOT NULL
        AND provider_subject != '';
    `);
  }

  public getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  public setSetting(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO app_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  public deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
  }

  public close(): void {
    this.db.close();
  }
}
