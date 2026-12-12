import { Router } from 'express';
import { AppConfig } from '../config.js';
import { AppDatabase, UserRow } from '../db.js';
import { encryptSecret } from '../crypto.js';
import {
  authenticateLocalUser,
  AuthedRequest,
  clearSessionCookie,
  completeOidcFlow,
  createSession,
  deleteSession,
  getUserCount,
  isLocalAuthEnabled,
  isLocalRegisterEnabled,
  registerLocalUser,
  requireAdmin,
  requireAuth,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  startOidcFlow,
} from '../auth.js';

function serializeUser(user: UserRow, config: AppConfig) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.display_name,
    avatarUrl: user.avatar_url,
    authProvider: user.auth_provider,
    isAdmin: user.is_admin === 1,
    syncIntervalMinutes: user.sync_interval_minutes,
    hasUserTmdbKey: Boolean(user.tmdb_api_key_enc),
    hasEnvTmdbKey: Boolean(config.tmdbApiKeyEnv),
  };
}

export function createAuthRouter(database: AppDatabase, config: AppConfig): Router {
  const router = Router();

  router.get('/providers', (_req, res) => {
    const hasUsers = getUserCount(database) > 0;
    const localAuthEnabled = isLocalAuthEnabled(database, config);
    const localRegisterEnabled = isLocalRegisterEnabled(database, config);
    res.json({
      hasUsers,
      localAuthEnabled: !hasUsers && config.oidcProviders.length === 0 ? true : localAuthEnabled,
      localRegisterEnabled: !hasUsers ? true : localAuthEnabled && localRegisterEnabled,
      oidcProviders: config.oidcProviders.map((p) => ({ id: p.id, name: p.name })),
    });
  });

  router.get('/me', (req: AuthedRequest, res) => {
    if (!req.user) {
      res.status(401).json({ error: '未登录' });
      return;
    }
    res.json({
      user: serializeUser(req.user, config),
      adminSettings: req.user.is_admin
        ? {
            localAuthEnabled: isLocalAuthEnabled(database, config),
            localRegisterEnabled: isLocalRegisterEnabled(database, config),
            oidcProvidersCount: config.oidcProviders.length,
          }
        : undefined,
    });
  });

  router.post('/register', (req, res) => {
    try {
      const hasUsers = getUserCount(database) > 0;
      const localEnabled = isLocalAuthEnabled(database, config);
      const regEnabled = isLocalRegisterEnabled(database, config);

      if (hasUsers && (!localEnabled || !regEnabled)) {
        res.status(403).json({ error: '管理员已关闭本地账号注册，请使用 OIDC 登录' });
        return;
      }

      const { username, password, displayName } = req.body as {
        username?: string;
        password?: string;
        displayName?: string;
      };
      if (!username || !password) {
        res.status(400).json({ error: '请输入用户名和密码' });
        return;
      }

      const user = registerLocalUser(database, config, username, password, displayName);
      const { token, expiresAt } = createSession(database, user.id);
      setSessionCookie(res, config, token, expiresAt);
      res.status(201).json({ user: serializeUser(user, config) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '注册失败' });
    }
  });

  router.post('/login', (req, res) => {
    if (!isLocalAuthEnabled(database, config)) {
      res.status(403).json({ error: '本地密码登录已关闭，请使用 Authentik / Google 登录' });
      return;
    }
    const { username, password } = req.body as { username?: string; password?: string };
    if (!username || !password) {
      res.status(400).json({ error: '请输入用户名和密码' });
      return;
    }
    const user = authenticateLocalUser(database, username, password);
    if (!user) {
      res.status(401).json({ error: '用户名或密码错误' });
      return;
    }
    const { token, expiresAt } = createSession(database, user.id);
    setSessionCookie(res, config, token, expiresAt);
    res.json({ user: serializeUser(user, config) });
  });

  router.post('/logout', (req, res) => {
    deleteSession(database, req.cookies?.[SESSION_COOKIE_NAME] as string | undefined);
    clearSessionCookie(res, config);
    res.json({ ok: true });
  });

  router.patch('/preferences', requireAuth, (req: AuthedRequest, res) => {
    const user = req.user!;
    const { displayName, syncIntervalMinutes, tmdbApiKey, clearTmdbKey } = req.body as {
      displayName?: string;
      syncIntervalMinutes?: number;
      tmdbApiKey?: string;
      clearTmdbKey?: boolean;
    };

    const nextDisplayName =
      typeof displayName === 'string' && displayName.trim().length > 0
        ? displayName.trim().slice(0, 50)
        : user.display_name;

    let nextInterval = user.sync_interval_minutes;
    if (typeof syncIntervalMinutes === 'number' && Number.isFinite(syncIntervalMinutes)) {
      nextInterval = Math.min(1440, Math.max(1, Math.round(syncIntervalMinutes)));
    }

    let nextTmdbEnc = user.tmdb_api_key_enc;
    if (clearTmdbKey) {
      nextTmdbEnc = null;
    } else if (typeof tmdbApiKey === 'string' && tmdbApiKey.trim().length > 0) {
      nextTmdbEnc = encryptSecret(tmdbApiKey.trim(), config.appSecret);
    }

    database.db
      .prepare(`
        UPDATE users
        SET display_name = ?, sync_interval_minutes = ?, tmdb_api_key_enc = ?, updated_at = datetime('now')
        WHERE id = ?
      `)
      .run(nextDisplayName, nextInterval, nextTmdbEnc, user.id);

    const updated = database.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(user.id) as unknown as UserRow;
    res.json({ user: serializeUser(updated, config) });
  });

  router.patch('/admin/settings', requireAdmin, (req: AuthedRequest, res) => {
    const { localAuthEnabled, localRegisterEnabled } = req.body as {
      localAuthEnabled?: boolean;
      localRegisterEnabled?: boolean;
    };

    if (localAuthEnabled === false && config.oidcProviders.length === 0) {
      res.status(400).json({
        error: '尚未通过环境变量配置 Authentik 或 Google OIDC，无法关闭本地登录',
      });
      return;
    }

    if (typeof localAuthEnabled === 'boolean') {
      database.setSetting('local_auth_enabled', String(localAuthEnabled));
    }
    if (typeof localRegisterEnabled === 'boolean') {
      database.setSetting('local_register_enabled', String(localRegisterEnabled));
    }

    res.json({
      localAuthEnabled: isLocalAuthEnabled(database, config),
      localRegisterEnabled: isLocalRegisterEnabled(database, config),
      oidcProvidersCount: config.oidcProviders.length,
    });
  });

  router.get('/oidc/:provider/start', async (req, res) => {
    const provider = config.oidcProviders.find((p) => p.id === req.params.provider);
    if (!provider) {
      res.status(404).send('该 OIDC 登录方式未配置');
      return;
    }
    try {
      const authUrl = await startOidcFlow(config, provider);
      res.redirect(authUrl);
    } catch (err) {
      const msg = encodeURIComponent(err instanceof Error ? err.message : 'OIDC 初始化失败');
      res.redirect(`/?auth_error=${msg}`);
    }
  });

  router.get('/oidc/:provider/callback', async (req, res) => {
    const provider = config.oidcProviders.find((p) => p.id === req.params.provider);
    if (!provider) {
      res.status(404).send('该 OIDC 登录方式未配置');
      return;
    }
    const { code, state, error, error_description } = req.query as Record<string, string | undefined>;
    if (error) {
      const msg = encodeURIComponent(error_description || error);
      res.redirect(`/?auth_error=${msg}`);
      return;
    }
    if (!code || !state) {
      res.redirect('/?auth_error=' + encodeURIComponent('缺少授权回调参数'));
      return;
    }
    try {
      const user = await completeOidcFlow(database, config, provider, code, state);
      const { token, expiresAt } = createSession(database, user.id);
      setSessionCookie(res, config, token, expiresAt);
      res.redirect('/');
    } catch (err) {
      const msg = encodeURIComponent(err instanceof Error ? err.message : 'OIDC 登录失败');
      res.redirect(`/?auth_error=${msg}`);
    }
  });

  return router;
}
