import { Router } from 'express';
import { AppConfig } from '../config.js';
import { AppDatabase, UserRow } from '../db.js';
import {
  authenticateLocalUser,
  AuthedRequest,
  clearSessionCookie,
  completeOidcFlow,
  createSession,
  deleteSession,
  getActiveOidcProviders,
  getGlobalSyncIntervalMinutes,
  getOidcCallbackUrl,
  getOidcProviderConfig,
  getUserCount,
  getUserIdentities,
  isLocalAuthEnabled,
  peekOidcStateMode,
  registerInitialAdmin,
  requireAdmin,
  requireAuth,
  saveOidcProviderConfig,
  SESSION_COOKIE_NAME,
  setGlobalSyncIntervalMinutes,
  setSessionCookie,
  startOidcFlow,
  unlinkUserIdentity,
} from '../auth.js';
import {
  cleanupImageCache,
  getImageCacheMaxMb,
  getImageCacheStats,
  getImageCacheTtlDays,
  getImageSourcePriority,
  getTmdbApiKey,
  ImageSourcePriority,
  setImageCacheTtlDays,
  setImageSourcePriority,
  setTmdbApiKey,
} from '../images.js';
import { testTmdbApiKey } from '../tmdb.js';
import { logger } from '../logger.js';

function serializeUser(database: AppDatabase, user: UserRow) {
  const identities = getUserIdentities(database, user.id).map((row) => ({
    provider: row.provider,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at,
  }));
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.display_name,
    avatarUrl: user.avatar_url,
    authProvider: user.auth_provider,
    isAdmin: user.is_admin === 1,
    createdAt: user.created_at,
    identities,
  };
}

function buildAdminSettingsPayload(database: AppDatabase, config: AppConfig) {
  const authentik = getOidcProviderConfig(database, config, 'authentik');
  const google = getOidcProviderConfig(database, config, 'google');
  const tmdbKeyInfo = getTmdbApiKey(database, config);
  return {
    localAuthEnabled: isLocalAuthEnabled(database, config),
    syncIntervalMinutes: getGlobalSyncIntervalMinutes(database, config),
    imageCacheTtlDays: getImageCacheTtlDays(database),
    imageCacheMaxMb: getImageCacheMaxMb(database),
    tmdb: {
      hasApiKey: Boolean(tmdbKeyInfo.apiKey),
      keySource: tmdbKeyInfo.source,
      imageSourcePriority: getImageSourcePriority(database),
    },
    publicUrl: config.publicUrl,
    authentik: {
      name: authentik.name,
      issuer: authentik.issuer,
      clientId: authentik.clientId,
      hasClientSecret: Boolean(authentik.clientSecret),
      scopes: authentik.scopes,
      enabled: authentik.enabled,
      allowRegister: authentik.allowRegister,
      callbackUrl: getOidcCallbackUrl(config, 'authentik'),
    },
    google: {
      name: google.name,
      clientId: google.clientId,
      hasClientSecret: Boolean(google.clientSecret),
      enabled: google.enabled,
      allowRegister: google.allowRegister,
      callbackUrl: getOidcCallbackUrl(config, 'google'),
    },
  };
}

export function createAuthRouter(database: AppDatabase, config: AppConfig, appVersion: string): Router {
  const router = Router();

  router.get('/providers', (_req, res) => {
    const hasUsers = getUserCount(database) > 0;
    const activeOidc = getActiveOidcProviders(database, config);
    const localAuthEnabled = isLocalAuthEnabled(database, config);
    res.json({
      version: appVersion,
      repoUrl: 'https://github.com/feimao999/EmbyTracktv',
      hasUsers,
      localAuthEnabled: !hasUsers && activeOidc.length === 0 ? true : localAuthEnabled,
      canRegisterAdmin: !hasUsers,
      oidcProviders: activeOidc.map((p) => ({
        id: p.id,
        name: p.name,
        allowRegister: p.allowRegister,
      })),
    });
  });

  router.get('/me', (req: AuthedRequest, res) => {
    if (!req.user) {
      res.status(401).json({ error: '未登录' });
      return;
    }
    const authk = getOidcProviderConfig(database, config, 'authentik');
    const google = getOidcProviderConfig(database, config, 'google');
    const availableOidcProviders = [
      {
        id: 'authentik' as const,
        name: authk.name || 'Authentik',
        enabled: Boolean(authk.enabled && authk.issuer && authk.clientId && authk.clientSecret),
      },
      {
        id: 'google' as const,
        name: google.name || 'Google',
        enabled: Boolean(google.enabled && google.clientId && google.clientSecret),
      },
    ];
    res.json({
      version: appVersion,
      repoUrl: 'https://github.com/feimao999/EmbyTracktv',
      user: serializeUser(database, req.user),
      availableOidcProviders,
      adminSettings: req.user.is_admin ? buildAdminSettingsPayload(database, config) : undefined,
    });
  });

  router.post('/register', (req, res) => {
    try {
      const { username, password, displayName } = req.body as {
        username?: string;
        password?: string;
        displayName?: string;
      };
      if (!username || !password) {
        res.status(400).json({ error: '请输入用户名和密码' });
        return;
      }

      const user = registerInitialAdmin(database, config, username, password, displayName);
      const { token, expiresAt } = createSession(database, user.id);
      setSessionCookie(req, res, config, token, expiresAt);
      logger.info('auth', `初始本地管理员注册成功: ${user.username}`);
      res.status(201).json({ user: serializeUser(database, user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '注册失败';
      const status = msg.includes('已存在管理员') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  router.post('/login', (req, res) => {
    if (!isLocalAuthEnabled(database, config)) {
      res.status(403).json({ error: '本地管理员登录已关闭，请使用 Authentik / Google 登录' });
      return;
    }
    const { username, password } = req.body as { username?: string; password?: string };
    if (!username || !password) {
      res.status(400).json({ error: '请输入用户名和密码' });
      return;
    }
    const user = authenticateLocalUser(database, username, password);
    if (!user) {
      logger.warn('auth', `本地登录失败: ${username}`);
      res.status(401).json({ error: '用户名或密码错误' });
      return;
    }
    const { token, expiresAt } = createSession(database, user.id);
    setSessionCookie(req, res, config, token, expiresAt);
    logger.info('auth', `本地用户登录成功: ${user.username}`);
    res.json({ user: serializeUser(database, user) });
  });

  router.post('/logout', (req, res) => {
    deleteSession(database, req.cookies?.[SESSION_COOKIE_NAME] as string | undefined);
    clearSessionCookie(req, res, config);
    res.json({ ok: true });
  });

  router.patch('/preferences', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const { displayName } = req.body as { displayName?: string };

    const nextDisplayName =
      typeof displayName === 'string' && displayName.trim().length > 0
        ? displayName.trim().slice(0, 50)
        : user.display_name;

    database.db
      .prepare(`
        UPDATE users
        SET display_name = ?, updated_at = datetime('now')
        WHERE id = ?
      `)
      .run(nextDisplayName, user.id);

    const updated = database.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(user.id) as unknown as UserRow;
    res.json({ user: serializeUser(database, updated) });
  });

  router.delete('/identities/:provider', requireAuth, (req: AuthedRequest, res) => {
    const pid = req.params.provider;
    if (pid !== 'authentik' && pid !== 'google') {
      res.status(400).json({ error: '不支持的登录方式' });
      return;
    }
    try {
      const updated = unlinkUserIdentity(database, req.user!.id, pid);
      logger.info('auth', `用户 ${req.user!.username} 已解绑 ${pid} 登录方式`);
      res.json({ user: serializeUser(database, updated) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '解绑失败' });
    }
  });

  router.patch('/admin/settings', requireAdmin, (req: AuthedRequest, res) => {
    try {
      const { syncIntervalMinutes, imageCacheTtlDays, tmdb, authentik, google } = req.body as {
        syncIntervalMinutes?: number;
        imageCacheTtlDays?: number;
        tmdb?: {
          apiKey?: string;
          clearApiKey?: boolean;
          imageSourcePriority?: ImageSourcePriority;
        };
        authentik?: {
          name?: string;
          issuer?: string;
          clientId?: string;
          clientSecret?: string;
          scopes?: string;
          enabled?: boolean;
          allowRegister?: boolean;
        };
        google?: {
          clientId?: string;
          clientSecret?: string;
          enabled?: boolean;
          allowRegister?: boolean;
        };
      };

      if (authentik) {
        saveOidcProviderConfig(database, config, 'authentik', authentik);
      }
      if (google) {
        saveOidcProviderConfig(database, config, 'google', google);
      }

      if (typeof syncIntervalMinutes === 'number' && Number.isFinite(syncIntervalMinutes)) {
        const clamped = setGlobalSyncIntervalMinutes(database, syncIntervalMinutes);
        logger.info('admin', `全站定时轮询间隔已更新为 ${clamped} 分钟`);
      }

      if (typeof imageCacheTtlDays === 'number' && Number.isFinite(imageCacheTtlDays)) {
        const clamped = setImageCacheTtlDays(database, imageCacheTtlDays);
        logger.info('admin', `图片缓存自动清理天数已更新为 ${clamped} 天`);
      }

      if (tmdb) {
        if (tmdb.clearApiKey) {
          setTmdbApiKey(database, config, null);
          logger.info('admin', '已清除网页配置的 TMDB API Key');
        } else if (typeof tmdb.apiKey === 'string' && tmdb.apiKey.trim().length > 0) {
          setTmdbApiKey(database, config, tmdb.apiKey.trim());
          logger.info('admin', '已更新 TMDB API Key');
        }
        if (tmdb.imageSourcePriority === 'tmdb_first' || tmdb.imageSourcePriority === 'emby_first') {
          const saved = setImageSourcePriority(database, tmdb.imageSourcePriority);
          logger.info('admin', `图片来源优先级已更新为 ${saved}`);
        }
      }

      res.json(buildAdminSettingsPayload(database, config));
    } catch (err) {
      logger.warn('admin', '保存管理员设置失败', {
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(400).json({ error: err instanceof Error ? err.message : '保存设置失败' });
    }
  });

  router.post('/admin/tmdb/test', requireAdmin, async (req: AuthedRequest, res) => {
    const body = req.body as { apiKey?: string } | undefined;
    const candidate =
      typeof body?.apiKey === 'string' && body.apiKey.trim().length > 0
        ? body.apiKey.trim()
        : getTmdbApiKey(database, config).apiKey;
    const result = await testTmdbApiKey(candidate);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error || 'TMDB 连接测试失败' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/admin/image-cache', requireAdmin, async (_req, res) => {
    try {
      const stats = await getImageCacheStats(database, config);
      res.json(stats);
    } catch (err) {
      logger.error('images', '读取图片缓存状态失败', err);
      res.status(500).json({ error: '读取图片缓存状态失败' });
    }
  });

  router.delete('/admin/image-cache', requireAdmin, async (_req, res) => {
    try {
      const result = await cleanupImageCache(database, config, { forceAll: true });
      const stats = await getImageCacheStats(database, config);
      res.json({ ok: true, ...result, stats });
    } catch (err) {
      logger.error('images', '清空图片缓存失败', err);
      res.status(500).json({ error: '清空图片缓存失败' });
    }
  });

  router.get('/admin/users', requireAdmin, (_req, res) => {
    const rows = database.db
      .prepare('SELECT * FROM users ORDER BY id ASC')
      .all() as unknown as UserRow[];
    res.json({ users: rows.map((row) => serializeUser(database, row)) });
  });

  router.patch('/admin/users/:id', requireAdmin, (req: AuthedRequest, res) => {
    const targetId = Number(req.params.id);
    const { isAdmin } = req.body as { isAdmin?: boolean };
    if (typeof isAdmin !== 'boolean') {
      res.status(400).json({ error: '缺少 isAdmin 参数' });
      return;
    }

    const target = database.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(targetId) as unknown as UserRow | undefined;
    if (!target) {
      res.status(404).json({ error: '用户不存在' });
      return;
    }

    // Local admin role is permanent and cannot be revoked
    if (!isAdmin && target.auth_provider === 'local') {
      res.status(400).json({ error: '本地管理员权限不可撤销' });
      return;
    }

    if (!isAdmin && target.is_admin === 1) {
      const adminCount = (
        database.db.prepare('SELECT COUNT(*) as cnt FROM users WHERE is_admin = 1').get() as {
          cnt: number;
        }
      ).cnt;
      if (adminCount <= 1) {
        res.status(400).json({ error: '系统至少需要保留一位管理员' });
        return;
      }
    }

    database.db
      .prepare("UPDATE users SET is_admin = ?, updated_at = datetime('now') WHERE id = ?")
      .run(isAdmin ? 1 : 0, targetId);

    logger.info('admin', `用户 ${target.username} 管理员权限已修改为 ${isAdmin}`);

    const updated = database.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(targetId) as unknown as UserRow;
    res.json({ user: serializeUser(database, updated) });
  });

  router.delete('/admin/users/:id', requireAdmin, (req: AuthedRequest, res) => {
    const targetId = Number(req.params.id);
    if (!Number.isFinite(targetId)) {
      res.status(400).json({ error: '无效的用户 ID' });
      return;
    }

    if (targetId === req.user!.id) {
      res.status(400).json({ error: '不能删除当前正在登录的账号' });
      return;
    }

    const target = database.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(targetId) as unknown as UserRow | undefined;
    if (!target) {
      res.status(404).json({ error: '用户不存在' });
      return;
    }

    if (target.auth_provider === 'local') {
      res.status(400).json({ error: '本地管理员账号不可删除' });
      return;
    }

    if (target.is_admin === 1) {
      const adminCount = (
        database.db.prepare('SELECT COUNT(*) as cnt FROM users WHERE is_admin = 1').get() as {
          cnt: number;
        }
      ).cnt;
      if (adminCount <= 1) {
        res.status(400).json({ error: '系统至少需要保留一位管理员' });
        return;
      }
    }

    database.db.exec('BEGIN');
    try {
      const delEvents = database.db.prepare('DELETE FROM watch_events WHERE user_id = ?').run(targetId);
      database.db.prepare('DELETE FROM up_next_items WHERE user_id = ?').run(targetId);
      database.db.prepare('DELETE FROM latest_items WHERE user_id = ?').run(targetId);
      database.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
      database.db.prepare('DELETE FROM user_identities WHERE user_id = ?').run(targetId);
      const delServers = database.db.prepare('DELETE FROM emby_servers WHERE user_id = ?').run(targetId);
      database.db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
      database.db.exec('COMMIT');

      logger.info('admin', `管理员 ${req.user!.username} 删除了用户 ${target.username} 及其全部记录`, {
        deletedWatchEvents: delEvents.changes,
        deletedServers: delServers.changes,
      });
      res.json({
        ok: true,
        deletedWatchEvents: delEvents.changes,
        deletedServers: delServers.changes,
      });
    } catch (err) {
      database.db.exec('ROLLBACK');
      logger.error('admin', `删除用户 #${targetId} 失败`, err);
      res.status(500).json({ error: '删除用户失败，请稍后重试' });
    }
  });

  router.get('/oidc/:provider/start', async (req, res) => {
    const pid = req.params.provider;
    if (pid !== 'authentik' && pid !== 'google') {
      res.status(404).send('不支持的 OIDC 登录方式');
      return;
    }
    const provider = getActiveOidcProviders(database, config).find((p) => p.id === pid);
    if (!provider) {
      res.status(404).send('该 OIDC 登录方式未启用');
      return;
    }
    try {
      const authUrl = await startOidcFlow(config, provider);
      res.redirect(authUrl);
    } catch (err) {
      logger.error('oidc', `启动 ${pid} OIDC 登录失败`, err);
      const msg = encodeURIComponent(err instanceof Error ? err.message : 'OIDC 初始化失败');
      res.redirect(`/?auth_error=${msg}`);
    }
  });

  router.get('/oidc/:provider/link', (req: AuthedRequest, res) => {
    const pid = req.params.provider;
    if (!req.user) {
      res.redirect('/?auth_error=' + encodeURIComponent('请先登录后再绑定第三方账号'));
      return;
    }
    if (req.user.auth_provider === 'local') {
      res.redirect('/settings?link_error=' + encodeURIComponent('本地管理员兜底账号不支持绑定第三方 OIDC'));
      return;
    }
    if (pid !== 'authentik' && pid !== 'google') {
      res.redirect('/settings?link_error=' + encodeURIComponent('不支持的 OIDC 登录方式'));
      return;
    }
    const provider = getActiveOidcProviders(database, config).find((p) => p.id === pid);
    if (!provider) {
      res.redirect('/settings?link_error=' + encodeURIComponent('该 OIDC 登录方式尚未启用'));
      return;
    }
    void startOidcFlow(config, provider, { mode: 'link', linkUserId: req.user.id })
      .then((authUrl) => {
        res.redirect(authUrl);
      })
      .catch((err) => {
        logger.error('oidc', `启动 ${pid} 账号绑定失败`, err);
        const msg = encodeURIComponent(err instanceof Error ? err.message : 'OIDC 初始化失败');
        res.redirect(`/settings?link_error=${msg}`);
      });
  });

  router.get('/oidc/:provider/callback', async (req: AuthedRequest, res) => {
    const pid = req.params.provider;
    if (pid !== 'authentik' && pid !== 'google') {
      res.status(404).send('不支持的 OIDC 登录方式');
      return;
    }
    const provider = getActiveOidcProviders(database, config).find((p) => p.id === pid);
    if (!provider) {
      res.status(404).send('该 OIDC 登录方式未启用');
      return;
    }
    const { code, state, error, error_description } = req.query as Record<string, string | undefined>;
    const flowMode = state ? peekOidcStateMode(state) : 'login';
    const errBase = flowMode === 'link' ? '/settings?link_error=' : '/?auth_error=';

    if (error) {
      logger.warn('oidc', `${pid} OIDC 回调返回错误: ${error_description || error}`);
      const msg = encodeURIComponent(error_description || error);
      res.redirect(`${errBase}${msg}`);
      return;
    }
    if (!code || !state) {
      res.redirect(`${errBase}${encodeURIComponent('缺少授权回调参数')}`);
      return;
    }
    try {
      const result = await completeOidcFlow(database, config, provider, code, state, req.user?.id);
      if (result.mode === 'link') {
        logger.info('oidc', `${pid} 账号绑定成功: ${result.user.username}`);
        res.redirect(`/settings?link_ok=${encodeURIComponent(provider.name)}`);
        return;
      }
      const { token, expiresAt } = createSession(database, result.user.id);
      setSessionCookie(req, res, config, token, expiresAt);
      logger.info('oidc', `${pid} OIDC 登录成功: ${result.user.username}${result.mergedByEmail ? ' (同邮箱自动合并)' : ''}`);
      res.redirect('/');
    } catch (err) {
      logger.error('oidc', `${pid} OIDC 回调处理失败`, err);
      const msg = encodeURIComponent(err instanceof Error ? err.message : 'OIDC 操作失败');
      res.redirect(`${errBase}${msg}`);
    }
  });

  return router;
}
