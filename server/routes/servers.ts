import { Router } from 'express';
import { AppConfig } from '../config.js';
import { AppDatabase, EmbyLibraryRow, EmbyServerRow } from '../db.js';
import { decryptSecret, encryptSecret } from '../crypto.js';
import { AuthedRequest, requireAuth } from '../auth.js';
import { authenticateEmbyByName, getEmbyUserViews, listEmbyUsersByApiKey, normalizeBaseUrl } from '../emby.js';
import {
  getSyncingServerIds,
  refreshServerLibraries,
  syncAllServersForUser,
  syncEmbyServer,
} from '../sync.js';
import { logger } from '../logger.js';

function formatServerWithLibraries(database: AppDatabase, server: EmbyServerRow, syncingSet: Set<number>) {
  const libraries = database.db
    .prepare('SELECT * FROM emby_libraries WHERE server_id = ? ORDER BY id ASC')
    .all(server.id) as unknown as EmbyLibraryRow[];

  return {
    id: server.id,
    name: server.name,
    baseUrl: server.base_url,
    authMode: server.auth_mode,
    embyUserId: server.emby_user_id,
    embyUsername: server.emby_username,
    importHistory: server.import_history === 1,
    initialSyncDone: server.initial_sync_done === 1,
    enabled: server.enabled === 1,
    syncing: syncingSet.has(server.id),
    lastSyncAt: server.last_sync_at,
    lastSyncStatus: server.last_sync_status,
    lastSyncError: server.last_sync_error,
    libraries: libraries.map((l) => ({
      id: l.id,
      embyLibraryId: l.emby_library_id,
      name: l.name,
      collectionType: l.collection_type,
      syncEnabled: l.sync_enabled === 1,
      isVisible: l.is_visible === 1,
    })),
  };
}

export function createServersRouter(database: AppDatabase, config: AppConfig): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', (req: AuthedRequest, res) => {
    const syncingSet = new Set(getSyncingServerIds());
    const servers = database.db
      .prepare('SELECT * FROM emby_servers WHERE user_id = ? ORDER BY id ASC')
      .all(req.user!.id) as unknown as EmbyServerRow[];
    res.json({
      servers: servers.map((s) => formatServerWithLibraries(database, s, syncingSet)),
    });
  });

  router.get('/sync-status', (req: AuthedRequest, res) => {
    const userServers = database.db
      .prepare('SELECT id FROM emby_servers WHERE user_id = ?')
      .all(req.user!.id) as Array<{ id: number }>;
    const userServerIds = new Set(userServers.map((s) => s.id));
    const syncingServerIds = getSyncingServerIds().filter((id) => userServerIds.has(id));
    res.json({
      syncing: syncingServerIds.length > 0,
      syncingServerIds,
    });
  });

  router.post('/probe-api-key', async (req: AuthedRequest, res) => {
    try {
      const { baseUrl, apiKey } = req.body as { baseUrl?: string; apiKey?: string };
      if (!baseUrl || !apiKey) {
        res.status(400).json({ error: '请填写 Emby 地址和 API Key' });
        return;
      }
      const result = await listEmbyUsersByApiKey(baseUrl, apiKey.trim());
      res.json({
        serverName: result.serverName,
        users: result.users.map((u) => ({ id: u.Id, name: u.Name })),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '连接 Emby 失败' });
    }
  });

  router.post('/', async (req: AuthedRequest, res) => {
    try {
      const {
        authMode = 'user_token',
        baseUrl,
        name,
        username,
        password,
        apiKey,
        embyUserId,
        embyUsername,
      } = req.body as {
        authMode?: 'user_token' | 'api_key';
        baseUrl?: string;
        name?: string;
        username?: string;
        password?: string;
        apiKey?: string;
        embyUserId?: string;
        embyUsername?: string;
      };

      if (!baseUrl) {
        res.status(400).json({ error: '请填写 Emby 服务器地址' });
        return;
      }

      const normalizedUrl = normalizeBaseUrl(baseUrl);
      let finalToken = '';
      let finalUserId = '';
      let finalUsername = '';
      let detectedName = '';

      if (authMode === 'api_key') {
        if (!apiKey || !embyUserId) {
          res.status(400).json({ error: 'EMBY API KEY 模式需要填写 API Key 并选择单个 Emby 用户' });
          return;
        }
        finalToken = apiKey.trim();
        finalUserId = embyUserId.trim();
        finalUsername = (embyUsername || '').trim();
        detectedName = new URL(normalizedUrl).host;
      } else {
        if (!username) {
          res.status(400).json({ error: '请填写 Emby 用户名' });
          return;
        }
        const authResult = await authenticateEmbyByName(normalizedUrl, username.trim(), password || '');
        finalToken = authResult.accessToken;
        finalUserId = authResult.userId;
        finalUsername = authResult.username;
        detectedName = authResult.serverName;
      }

      const finalName = (name || detectedName || 'Emby 服务器').trim().slice(0, 60);
      const tokenEnc = encryptSecret(finalToken, config.appSecret);

      const inserted = database.db
        .prepare(`
          INSERT INTO emby_servers (
            user_id, name, base_url, auth_mode, emby_user_id, emby_username,
            token_enc, import_history
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          req.user!.id,
          finalName,
          normalizedUrl,
          authMode,
          finalUserId,
          finalUsername,
          tokenEnc,
          0,
        );

      const serverId = Number(inserted.lastInsertRowid);
      const server = database.db
        .prepare('SELECT * FROM emby_servers WHERE id = ?')
        .get(serverId) as unknown as EmbyServerRow;

      await refreshServerLibraries(database, config, server);
      logger.info('servers', `用户 ${req.user!.username} 添加了 Emby 服务器: ${finalName} (#${serverId})`);

      // Run initial sync asynchronously in background (never blocks HTTP response!)
      void syncEmbyServer(database, config, serverId).catch((err) => {
        logger.error('servers', `后台首次同步失败 (#${serverId})`, err);
      });

      const fresh = database.db
        .prepare('SELECT * FROM emby_servers WHERE id = ?')
        .get(serverId) as unknown as EmbyServerRow;

      res.status(201).json({
        server: formatServerWithLibraries(database, fresh, new Set(getSyncingServerIds())),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '添加 Emby 服务器失败' });
    }
  });

  router.patch('/:id', async (req: AuthedRequest, res) => {
    try {
      const serverId = Number(req.params.id);
      const server = database.db
        .prepare('SELECT * FROM emby_servers WHERE id = ? AND user_id = ?')
        .get(serverId, req.user!.id) as unknown as EmbyServerRow | undefined;
      if (!server) {
        res.status(404).json({ error: '服务器不存在' });
        return;
      }

      const {
        name,
        enabled,
        baseUrl,
        authMode,
        username,
        password,
        apiKey,
        embyUserId,
        embyUsername,
      } = req.body as {
        name?: string;
        enabled?: boolean;
        baseUrl?: string;
        authMode?: 'user_token' | 'api_key';
        username?: string;
        password?: string;
        apiKey?: string;
        embyUserId?: string;
        embyUsername?: string;
      };

      const nextName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : server.name;
      const nextEnabled = typeof enabled === 'boolean' ? (enabled ? 1 : 0) : server.enabled;
      const nextBaseUrl =
        typeof baseUrl === 'string' && baseUrl.trim() ? normalizeBaseUrl(baseUrl) : server.base_url;
      const nextAuthMode: 'user_token' | 'api_key' = authMode || server.auth_mode;

      let nextTokenEnc = server.token_enc;
      let nextEmbyUserId = server.emby_user_id;
      let nextEmbyUsername = server.emby_username;
      let connectionChanged = nextBaseUrl !== server.base_url;

      const updatingCredentials =
        (nextAuthMode === 'user_token' &&
          ((typeof username === 'string' && username.trim().length > 0) ||
            (typeof password === 'string' && password.length > 0))) ||
        (nextAuthMode === 'api_key' &&
          ((typeof apiKey === 'string' && apiKey.trim().length > 0) ||
            (typeof embyUserId === 'string' && embyUserId.trim().length > 0 && embyUserId.trim() !== server.emby_user_id)));

      if (updatingCredentials) {
        connectionChanged = true;
        if (nextAuthMode === 'api_key') {
          const finalKey =
            typeof apiKey === 'string' && apiKey.trim()
              ? apiKey.trim()
              : decryptSecret(server.token_enc, config.appSecret);
          const targetUserId = (embyUserId || server.emby_user_id).trim();
          if (!finalKey || !targetUserId) {
            res.status(400).json({ error: 'EMBY API KEY 模式需要填写 API Key 并选择 Emby 用户' });
            return;
          }
          // Verify key + user connectivity before saving
          await getEmbyUserViews(nextBaseUrl, finalKey, targetUserId);
          nextTokenEnc = encryptSecret(finalKey, config.appSecret);
          nextEmbyUserId = targetUserId;
          if (typeof embyUsername === 'string' && embyUsername.trim()) {
            nextEmbyUsername = embyUsername.trim();
          }
        } else {
          const targetUsername = (username || server.emby_username).trim();
          if (!targetUsername) {
            res.status(400).json({ error: '请填写 Emby 用户名' });
            return;
          }
          const authResult = await authenticateEmbyByName(nextBaseUrl, targetUsername, password || '');
          nextTokenEnc = encryptSecret(authResult.accessToken, config.appSecret);
          nextEmbyUserId = authResult.userId;
          nextEmbyUsername = authResult.username;
        }
      } else if (connectionChanged) {
        // Validate new URL with existing token before saving
        const existingToken = decryptSecret(server.token_enc, config.appSecret);
        await getEmbyUserViews(nextBaseUrl, existingToken, server.emby_user_id);
      }

      database.db
        .prepare(`
          UPDATE emby_servers
          SET name = ?, base_url = ?, auth_mode = ?, emby_user_id = ?, emby_username = ?, token_enc = ?, enabled = ?
          WHERE id = ?
        `)
        .run(
          nextName,
          nextBaseUrl,
          nextAuthMode,
          nextEmbyUserId,
          nextEmbyUsername,
          nextTokenEnc,
          nextEnabled,
          serverId,
        );

      const updated = database.db
        .prepare('SELECT * FROM emby_servers WHERE id = ?')
        .get(serverId) as unknown as EmbyServerRow;

      if (connectionChanged) {
        await refreshServerLibraries(database, config, updated);
      }

      logger.info('servers', `用户 ${req.user!.username} 更新了 Emby 服务器配置: ${nextName} (#${serverId})`);
      res.json({ server: formatServerWithLibraries(database, updated, new Set(getSyncingServerIds())) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新 Emby 服务器失败' });
    }
  });

  router.delete('/:id', (req: AuthedRequest, res) => {
    const serverId = Number(req.params.id);
    const server = database.db
      .prepare('SELECT * FROM emby_servers WHERE id = ? AND user_id = ?')
      .get(serverId, req.user!.id) as unknown as EmbyServerRow | undefined;
    if (!server) {
      res.status(404).json({ error: '服务器不存在' });
      return;
    }

    const keepHistory = req.query.keepHistory === 'true';
    if (!keepHistory) {
      database.db
        .prepare('DELETE FROM watch_events WHERE user_id = ? AND server_id = ?')
        .run(req.user!.id, serverId);
    }
    database.db.prepare('DELETE FROM emby_servers WHERE id = ?').run(serverId);
    logger.info('servers', `移除了 Emby 服务器: ${server.name} (#${serverId})`, { keepHistory });
    res.json({ ok: true });
  });

  router.post('/:id/refresh-libraries', async (req: AuthedRequest, res) => {
    const serverId = Number(req.params.id);
    const server = database.db
      .prepare('SELECT * FROM emby_servers WHERE id = ? AND user_id = ?')
      .get(serverId, req.user!.id) as unknown as EmbyServerRow | undefined;
    if (!server) {
      res.status(404).json({ error: '服务器不存在' });
      return;
    }
    try {
      await refreshServerLibraries(database, config, server);
      res.json({ server: formatServerWithLibraries(database, server, new Set(getSyncingServerIds())) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '刷新媒体库失败' });
    }
  });

  router.patch('/:id/libraries/:libId', (req: AuthedRequest, res) => {
    const serverId = Number(req.params.id);
    const libId = Number(req.params.libId);
    const server = database.db
      .prepare('SELECT * FROM emby_servers WHERE id = ? AND user_id = ?')
      .get(serverId, req.user!.id) as unknown as EmbyServerRow | undefined;
    if (!server) {
      res.status(404).json({ error: '服务器不存在' });
      return;
    }

    const lib = database.db
      .prepare('SELECT * FROM emby_libraries WHERE id = ? AND server_id = ?')
      .get(libId, serverId) as unknown as EmbyLibraryRow | undefined;
    if (!lib) {
      res.status(404).json({ error: '媒体库不存在' });
      return;
    }

    const { syncEnabled, isVisible } = req.body as {
      syncEnabled?: boolean;
      isVisible?: boolean;
    };

    const nextSync = typeof syncEnabled === 'boolean' ? (syncEnabled ? 1 : 0) : lib.sync_enabled;
    const nextVisible = typeof isVisible === 'boolean' ? (isVisible ? 1 : 0) : lib.is_visible;

    database.db
      .prepare('UPDATE emby_libraries SET sync_enabled = ?, is_visible = ? WHERE id = ?')
      .run(nextSync, nextVisible, libId);

    res.json({
      library: {
        id: lib.id,
        embyLibraryId: lib.emby_library_id,
        name: lib.name,
        collectionType: lib.collection_type,
        syncEnabled: nextSync === 1,
        isVisible: nextVisible === 1,
      },
    });
  });

  router.post('/:id/sync', async (req: AuthedRequest, res) => {
    const serverId = Number(req.params.id);
    const server = database.db
      .prepare('SELECT * FROM emby_servers WHERE id = ? AND user_id = ?')
      .get(serverId, req.user!.id) as unknown as EmbyServerRow | undefined;
    if (!server) {
      res.status(404).json({ error: '服务器不存在' });
      return;
    }

    const fullScan = req.query.full === 'true';
    const wait = req.query.wait === 'true';

    if (wait) {
      const result = await syncEmbyServer(database, config, serverId, { fullScan });
      const updated = database.db
        .prepare('SELECT * FROM emby_servers WHERE id = ?')
        .get(serverId) as unknown as EmbyServerRow;
      res.json({
        result,
        server: formatServerWithLibraries(database, updated, new Set(getSyncingServerIds())),
      });
      return;
    }

    void syncEmbyServer(database, config, serverId, { fullScan }).catch((err) => {
      logger.error('servers', `手动后台同步失败 (#${serverId})`, err);
    });
    res.status(202).json({ started: true, syncing: true, serverId });
  });

  router.post('/sync-all', async (req: AuthedRequest, res) => {
    const wait = req.query.wait === 'true';
    if (wait) {
      const results = await syncAllServersForUser(database, config, req.user!.id);
      res.json({ results });
      return;
    }
    void syncAllServersForUser(database, config, req.user!.id).catch((err) => {
      logger.error('servers', `用户 ${req.user!.username} 手动全量同步失败`, err);
    });
    res.status(202).json({ started: true, syncing: true });
  });

  return router;
}
