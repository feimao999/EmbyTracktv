import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { loadConfig, AppConfig } from './config.js';
import { AppDatabase } from './db.js';
import {
  applyLocalAdminResetFromEnv,
  attachAuthMiddleware,
  clearAllSessions,
  getActiveOidcProviders,
  getGlobalSyncIntervalMinutes,
} from './auth.js';
import { createAuthRouter } from './routes/auth.js';
import { createServersRouter } from './routes/servers.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { SyncScheduler } from './scheduler.js';
import { logger } from './logger.js';

function readAppVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version || '1.5.2';
  } catch {
    return '1.5.2';
  }
}

export function createApp(database: AppDatabase, config: AppConfig) {
  const app = express();
  const appVersion = readAppVersion();

  // Clear all previous sessions on every container/process start so clients must re-login after restart
  const clearedSessions = clearAllSessions(database);
  if (clearedSessions > 0) {
    logger.info('auth', `服务已重启，已清空 ${clearedSessions} 条历史登录会话，所有浏览器需重新登录`);
  }

  // Apply optional env-based local admin password reset / recovery on startup
  applyLocalAdminResetFromEnv(database, config);

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use('/api', (req, res, next) => {
    if (!req.path.startsWith('/image/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });
  app.use(attachAuthMiddleware(database, config));

  // Request logging for errors & slow calls (helps Dockge troubleshooting without noise)
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - start;
      if (res.statusCode >= 500) {
        logger.error('http', `${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms)`);
      } else if (ms >= 1500 && !req.originalUrl.includes('/image/')) {
        logger.warn('http', `慢请求 ${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms)`);
      }
    });
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      version: appVersion,
      repoUrl: 'https://github.com/feimao999/EmbyTracktv',
      time: new Date().toISOString(),
    });
  });

  app.use('/api/auth', createAuthRouter(database, config, appVersion));
  app.use('/api/servers', createServersRouter(database, config));
  app.use('/api', createDashboardRouter(database, config));

  // Serve built Vite SPA in production
  const webDist = path.resolve(process.cwd(), 'web/dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist, { maxAge: '7d', index: false }));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile('index.html', { root: webDist });
    });
  }

  return app;
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js'));

if (isDirectRun) {
  const config = loadConfig();
  const database = new AppDatabase(config.dbPath);
  const appVersion = readAppVersion();
  const app = createApp(database, config);
  const scheduler = new SyncScheduler(database, config);
  scheduler.start();

  const server = app.listen(config.port, config.host, () => {
    logger.info('boot', `EmbyTracktv v${appVersion} 已启动`, {
      listen: `http://${config.host}:${config.port}`,
      publicUrl: config.publicUrl,
      syncIntervalMinutes: getGlobalSyncIntervalMinutes(database, config),
      tmdbFallback: Boolean(config.tmdbApiKeyEnv),
      oidcProviders: getActiveOidcProviders(database, config).map((p) => p.name),
    });
  });

  const shutdown = () => {
    logger.info('boot', '收到退出信号，正在安全关闭服务...');
    scheduler.stop();
    server.close(() => {
      database.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
