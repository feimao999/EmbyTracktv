import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { loadConfig, AppConfig } from './config.js';
import { AppDatabase } from './db.js';
import { attachAuthMiddleware, getActiveOidcProviders } from './auth.js';
import { createAuthRouter } from './routes/auth.js';
import { createServersRouter } from './routes/servers.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { SyncScheduler } from './scheduler.js';

export function createApp(database: AppDatabase, config: AppConfig) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use(attachAuthMiddleware(database));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', time: new Date().toISOString() });
  });

  app.use('/api/auth', createAuthRouter(database, config));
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
  const app = createApp(database, config);
  const scheduler = new SyncScheduler(database, config);
  scheduler.start();

  const server = app.listen(config.port, config.host, () => {
    console.log(`[EmbyLog] Listening on http://${config.host}:${config.port}`);
    console.log(`[EmbyLog] Public URL: ${config.publicUrl}`);
    console.log(
      `[EmbyLog] OIDC providers: ${getActiveOidcProviders(database, config).map((p) => p.name).join(', ') || 'none (local admin auth active)'}`,
    );
  });

  const shutdown = () => {
    scheduler.stop();
    server.close(() => {
      database.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
