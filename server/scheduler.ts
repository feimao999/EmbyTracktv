import { AppConfig } from './config.js';
import { AppDatabase } from './db.js';
import { getGlobalSyncIntervalMinutes } from './auth.js';
import { cleanupImageCache, getImageCacheLastCleanupAt } from './images.js';
import { syncEmbyServer } from './sync.js';
import { logger } from './logger.js';

const IMAGE_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // Check & prune expired/LRU images every 6 hours

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly database: AppDatabase,
    private readonly config: AppConfig,
  ) {}

  public start(): void {
    if (this.timer) return;
    const intervalMins = getGlobalSyncIntervalMinutes(this.database, this.config);
    logger.info('scheduler', `定时同步调度器已启动，当前全站轮询间隔 ${intervalMins} 分钟`);

    // Check every 60 seconds which Emby servers are due for polling
    this.timer = setInterval(() => {
      void this.tick();
    }, 60_000);

    // Run an initial light check 15 seconds after boot (never blocks startup healthcheck)
    setTimeout(() => {
      void this.tick();
    }, 15_000);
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
      const intervalMinutes = getGlobalSyncIntervalMinutes(this.database, this.config);
      const intervalMs = Math.max(1, intervalMinutes) * 60_000;

      const rows = this.database.db
        .prepare(`
          SELECT id, name, last_sync_at
          FROM emby_servers
          WHERE enabled = 1
        `)
        .all() as Array<{
        id: number;
        name: string;
        last_sync_at: string | null;
      }>;

      const now = Date.now();
      for (const row of rows) {
        const lastMs = row.last_sync_at ? Date.parse(row.last_sync_at) : 0;
        if (!lastMs || Number.isNaN(lastMs) || now - lastMs >= intervalMs) {
          logger.info('scheduler', `触发定时轮询同步: ${row.name} (#${row.id})`);
          try {
            await syncEmbyServer(this.database, this.config, row.id);
          } catch (err) {
            logger.error('scheduler', `服务器 ${row.name} (#${row.id}) 定时同步异常`, err);
          }
        }
      }

      const lastCleanupIso = getImageCacheLastCleanupAt(this.database);
      const lastCleanupMs = lastCleanupIso ? Date.parse(lastCleanupIso) : 0;
      if (!lastCleanupMs || Number.isNaN(lastCleanupMs) || now - lastCleanupMs >= IMAGE_CLEANUP_INTERVAL_MS) {
        try {
          await cleanupImageCache(this.database, this.config);
        } catch (err) {
          logger.error('scheduler', '定时清理图片缓存异常', err);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
