import { AppConfig } from './config.js';
import { AppDatabase } from './db.js';
import { syncEmbyServer } from './sync.js';

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly database: AppDatabase,
    private readonly config: AppConfig,
  ) {}

  public start(): void {
    if (this.timer) return;
    // Check every 30 seconds which Emby servers are due for polling
    this.timer = setInterval(() => {
      void this.tick();
    }, 30_000);
    // Run an initial check 8 seconds after boot
    setTimeout(() => {
      void this.tick();
    }, 8_000);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const rows = this.database.db
        .prepare(`
          SELECT s.id, s.last_sync_at, u.sync_interval_minutes
          FROM emby_servers s
          JOIN users u ON u.id = s.user_id
          WHERE s.enabled = 1
        `)
        .all() as Array<{
        id: number;
        last_sync_at: string | null;
        sync_interval_minutes: number;
      }>;

      const now = Date.now();
      for (const row of rows) {
        const intervalMs = Math.max(1, row.sync_interval_minutes || this.config.defaultSyncIntervalMinutes) * 60_000;
        const lastMs = row.last_sync_at ? Date.parse(row.last_sync_at) : 0;
        if (!lastMs || Number.isNaN(lastMs) || now - lastMs >= intervalMs) {
          try {
            await syncEmbyServer(this.database, this.config, row.id);
          } catch (err) {
            console.error(`[scheduler] server ${row.id} sync error:`, err);
          }
        }
      }
    } finally {
      this.running = false;
    }
  }
}
