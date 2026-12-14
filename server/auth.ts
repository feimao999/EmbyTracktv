import type { Request, Response, NextFunction } from 'express';
import { AppConfig, OidcProviderConfig } from './config.js';
import { AppDatabase, UserIdentityRow, UserRow } from './db.js';
import { logger } from './logger.js';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  randomToken,
  sha256Base64Url,
  sha256Hex,
  verifyPassword,
} from './crypto.js';

export const SESSION_COOKIE_NAME = 'embylog_session';
const SESSION_DAYS = 30;

interface StoredOidcSetting {
  name: string;
  issuer: string;
  clientId: string;
  clientSecretEnc: string;
  scopes: string;
  enabled: boolean;
  allowRegister: boolean;
}

interface OidcDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
}

interface PendingOidcState {
  providerId: string;
  mode: 'login' | 'link';
  linkUserId?: number;
  codeVerifier: string;
  nonce: string;
  createdAt: number;
}

export interface OidcUserProfile {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  preferredUsername: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface CompletedOidcResult {
  user: UserRow;
  mode: 'login' | 'link';
  mergedByEmail?: boolean;
}

const discoveryCache = new Map<string, { doc: OidcDiscoveryDoc; fetchedAt: number }>();
const pendingOidcStates = new Map<string, PendingOidcState>();

export function isLocalAuthEnabled(_database: AppDatabase, config: AppConfig): boolean {
  return config.allowLocalAuthEnv;
}

export function getGlobalSyncIntervalMinutes(database: AppDatabase, config: AppConfig): number {
  const stored = database.getSetting('sync_interval_minutes');
  if (stored !== null) {
    const n = Number(stored);
    if (Number.isFinite(n) && n >= 1) return Math.min(1440, Math.round(n));
  }
  return config.defaultSyncIntervalMinutes;
}

export function setGlobalSyncIntervalMinutes(database: AppDatabase, minutes: number): number {
  const clamped = Math.min(1440, Math.max(1, Math.round(minutes)));
  database.setSetting('sync_interval_minutes', String(clamped));
  return clamped;
}

export function getUserCount(database: AppDatabase): number {
  const row = database.db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  return row.cnt;
}

export function getOidcProviderConfig(
  database: AppDatabase,
  config: AppConfig,
  id: 'authentik' | 'google',
): OidcProviderConfig {
  const raw = database.getSetting(`oidc_provider_${id}`);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as StoredOidcSetting;
      let secret = '';
      if (parsed.clientSecretEnc) {
        try {
          secret = decryptSecret(parsed.clientSecretEnc, config.appSecret);
        } catch {
          secret = '';
        }
      }
      return {
        id,
        name: parsed.name || (id === 'google' ? 'Google' : 'Authentik'),
        issuer: id === 'google' ? 'https://accounts.google.com' : (parsed.issuer || '').replace(/\/+$/, ''),
        clientId: parsed.clientId || '',
        clientSecret: secret,
        scopes: parsed.scopes || 'openid profile email',
        enabled: Boolean(parsed.enabled),
        allowRegister: parsed.allowRegister !== false,
      };
    } catch {
      // fall through to defaults
    }
  }

  const envDef = config.envOidcDefaults[id];
  if (envDef) {
    return { id, ...envDef };
  }

  return {
    id,
    name: id === 'google' ? 'Google' : 'Authentik',
    issuer: id === 'google' ? 'https://accounts.google.com' : '',
    clientId: '',
    clientSecret: '',
    scopes: 'openid profile email',
    enabled: false,
    allowRegister: id === 'authentik',
  };
}

export function saveOidcProviderConfig(
  database: AppDatabase,
  config: AppConfig,
  id: 'authentik' | 'google',
  patch: {
    name?: string;
    issuer?: string;
    clientId?: string;
    clientSecret?: string;
    scopes?: string;
    enabled?: boolean;
    allowRegister?: boolean;
  },
): OidcProviderConfig {
  const current = getOidcProviderConfig(database, config, id);
  const nextSecret =
    typeof patch.clientSecret === 'string' && patch.clientSecret.trim().length > 0
      ? patch.clientSecret.trim()
      : current.clientSecret;

  const nextIssuer =
    id === 'google'
      ? 'https://accounts.google.com'
      : (typeof patch.issuer === 'string' ? patch.issuer.trim() : current.issuer).replace(/\/+$/, '');

  const nextClientId = typeof patch.clientId === 'string' ? patch.clientId.trim() : current.clientId;
  const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
  const nextAllowRegister =
    typeof patch.allowRegister === 'boolean' ? patch.allowRegister : current.allowRegister;

  if (nextEnabled && (!nextIssuer || !nextClientId || !nextSecret)) {
    throw new Error(
      id === 'google'
        ? '启用 Google 登录前请先填完 Client ID 和 Client Secret'
        : '启用 Authentik 登录前请先填完 Issuer URL、Client ID 和 Client Secret',
    );
  }

  const stored: StoredOidcSetting = {
    name:
      typeof patch.name === 'string' && patch.name.trim()
        ? patch.name.trim().slice(0, 40)
        : current.name,
    issuer: nextIssuer,
    clientId: nextClientId,
    clientSecretEnc: nextSecret ? encryptSecret(nextSecret, config.appSecret) : '',
    scopes:
      typeof patch.scopes === 'string' && patch.scopes.trim()
        ? patch.scopes.trim()
        : current.scopes || 'openid profile email',
    enabled: nextEnabled,
    allowRegister: nextAllowRegister,
  };

  database.setSetting(`oidc_provider_${id}`, JSON.stringify(stored));
  discoveryCache.delete(nextIssuer);
  return getOidcProviderConfig(database, config, id);
}

export function getActiveOidcProviders(database: AppDatabase, config: AppConfig): OidcProviderConfig[] {
  const list: OidcProviderConfig[] = [];
  for (const id of ['authentik', 'google'] as const) {
    const p = getOidcProviderConfig(database, config, id);
    if (p.enabled && p.issuer && p.clientId && p.clientSecret) {
      list.push(p);
    }
  }
  return list;
}

export function createSession(database: AppDatabase, userId: number): { token: string; expiresAt: Date } {
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  database.db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(tokenHash, userId, expiresAt.toISOString());
  return { token, expiresAt };
}

export function shouldUseSecureCookie(req: Request, config: AppConfig): boolean {
  if (typeof config.cookieSecure === 'boolean') return config.cookieSecure;
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return Boolean(req.secure || proto === 'https');
}

export function setSessionCookie(
  req: Request,
  res: Response,
  config: AppConfig,
  token: string,
  expiresAt: Date,
): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(req, config),
    expires: expiresAt,
    path: '/',
  });
}

export function clearSessionCookie(req: Request, res: Response, config: AppConfig): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(req, config),
    path: '/',
  });
}

export function getUserFromSessionToken(database: AppDatabase, rawToken: string | undefined): UserRow | null {
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  const row = database.db
    .prepare(`
      SELECT u.*
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `)
    .get(tokenHash, new Date().toISOString()) as unknown as UserRow | undefined;
  return row || null;
}

export function deleteSession(database: AppDatabase, rawToken: string | undefined): void {
  if (!rawToken) return;
  database.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(rawToken));
}

export function clearAllSessions(database: AppDatabase): number {
  const res = database.db.prepare('DELETE FROM sessions').run();
  return Number(res.changes || 0);
}

export function applyLocalAdminResetFromEnv(
  database: AppDatabase,
  config: AppConfig,
): { action: 'none' | 'reset' | 'recreated' | 'invalid'; username?: string } {
  const newPassword = config.resetLocalAdminPassword;
  if (!newPassword) {
    return { action: 'none' };
  }
  if (newPassword.length < 6) {
    logger.warn('auth', 'RESET_LOCAL_ADMIN_PASSWORD 长度至少需要 6 位，已忽略本次重置');
    return { action: 'invalid' };
  }

  let requestedUsername: string | undefined;
  if (config.resetLocalAdminUsername) {
    const clean = config.resetLocalAdminUsername.trim().toLowerCase();
    if (/^[a-z0-9._-]{3,32}$/.test(clean)) {
      requestedUsername = clean;
    } else {
      logger.warn('auth', 'RESET_LOCAL_ADMIN_USERNAME 格式无效（需 3~32 位字母/数字/._-），将保持原用户名或默认 admin');
    }
  }

  const hash = hashPassword(newPassword);
  const existing = database.db
    .prepare("SELECT * FROM users WHERE auth_provider = 'local' ORDER BY id ASC LIMIT 1")
    .get() as unknown as UserRow | undefined;

  if (existing) {
    let nextUsername = existing.username;
    if (requestedUsername && requestedUsername !== existing.username) {
      const conflict = database.db
        .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
        .get(requestedUsername, existing.id);
      if (conflict) {
        logger.warn('auth', `用户名 ${requestedUsername} 已被其他账号占用，保留原本地管理员用户名: ${existing.username}`);
      } else {
        nextUsername = requestedUsername;
      }
    }

    database.db
      .prepare("UPDATE users SET username = ?, password_hash = ?, is_admin = 1, updated_at = datetime('now') WHERE id = ?")
      .run(nextUsername, hash, existing.id);
    database.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);

    logger.info(
      'auth',
      `已通过环境变量重置本地管理员密码，当前用户名: ${nextUsername}（登录成功后请尽快从 docker-compose.yml 移除 RESET_LOCAL_ADMIN_PASSWORD）`,
    );
    return { action: 'reset', username: nextUsername };
  }

  // Recreate local admin if it was previously deleted
  let candidate = requestedUsername || 'admin';
  if (database.db.prepare('SELECT id FROM users WHERE username = ?').get(candidate)) {
    candidate = 'local_admin';
    let suffix = 1;
    while (database.db.prepare('SELECT id FROM users WHERE username = ?').get(candidate)) {
      candidate = `local_admin_${suffix++}`;
    }
  }

  database.db
    .prepare(`
      INSERT INTO users (username, display_name, password_hash, auth_provider, is_admin, sync_interval_minutes)
      VALUES (?, ?, ?, 'local', 1, ?)
    `)
    .run(candidate, candidate, hash, config.defaultSyncIntervalMinutes);

  logger.info(
    'auth',
    `检测到本地管理员不存在，已通过环境变量重新创建本地管理员，用户名: ${candidate}（登录成功后请尽快从 docker-compose.yml 移除 RESET_LOCAL_ADMIN_PASSWORD）`,
  );
  return { action: 'recreated', username: candidate };
}

export function registerInitialAdmin(
  database: AppDatabase,
  config: AppConfig,
  username: string,
  password: string,
  displayName?: string,
): UserRow {
  if (getUserCount(database) > 0) {
    throw new Error('已存在管理员账号，本系统仅支持通过 Authentik 或 Google 注册新用户');
  }
  const cleanUsername = username.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(cleanUsername)) {
    throw new Error('用户名需为 3~32 位字母、数字、点、下划线或连字符');
  }
  if (password.length < 6) {
    throw new Error('密码长度至少为 6 位');
  }

  const hash = hashPassword(password);
  const res = database.db
    .prepare(`
      INSERT INTO users (username, display_name, password_hash, auth_provider, is_admin, sync_interval_minutes)
      VALUES (?, ?, ?, 'local', 1, ?)
    `)
    .run(
      cleanUsername,
      (displayName || cleanUsername).trim(),
      hash,
      config.defaultSyncIntervalMinutes,
    );

  return database.db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(Number(res.lastInsertRowid)) as unknown as UserRow;
}

export function authenticateLocalUser(
  database: AppDatabase,
  username: string,
  password: string,
): UserRow | null {
  const clean = username.trim().toLowerCase();
  const user = database.db
    .prepare('SELECT * FROM users WHERE username = ? OR lower(email) = ?')
    .get(clean, clean) as unknown as UserRow | undefined;
  if (!user || !user.password_hash) return null;
  if (!verifyPassword(password, user.password_hash)) return null;
  return user;
}

async function fetchOidcDiscovery(provider: OidcProviderConfig): Promise<OidcDiscoveryDoc> {
  const cached = discoveryCache.get(provider.issuer);
  if (cached && Date.now() - cached.fetchedAt < 30 * 60 * 1000) {
    return cached.doc;
  }
  const url = `${provider.issuer}/.well-known/openid-configuration`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`OIDC Discovery 失败 (${res.status}): ${url}`);
  }
  const doc = (await res.json()) as OidcDiscoveryDoc;
  if (!doc.authorization_endpoint || !doc.token_endpoint) {
    throw new Error('OIDC Discovery 响应缺少必要端点');
  }
  discoveryCache.set(provider.issuer, { doc, fetchedAt: Date.now() });
  return doc;
}

export function getOidcCallbackUrl(config: AppConfig, providerId: string): string {
  return `${config.publicUrl}/api/auth/oidc/${providerId}/callback`;
}

export function getUserIdentities(database: AppDatabase, userId: number): UserIdentityRow[] {
  return database.db
    .prepare('SELECT * FROM user_identities WHERE user_id = ? ORDER BY id ASC')
    .all(userId) as unknown as UserIdentityRow[];
}

export function unlinkUserIdentity(
  database: AppDatabase,
  userId: number,
  provider: string,
): UserRow {
  const user = database.db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(userId) as unknown as UserRow | undefined;
  if (!user) {
    throw new Error('用户不存在');
  }
  if (user.auth_provider === 'local') {
    throw new Error('本地管理员账号不支持解绑操作');
  }

  const identities = getUserIdentities(database, userId);
  const target = identities.find((item) => item.provider === provider);
  if (!target) {
    throw new Error('当前账号未绑定该登录方式');
  }
  if (identities.length <= 1) {
    throw new Error('至少需要保留一种登录方式，无法解绑');
  }

  const remaining = identities.filter((item) => item.provider !== provider);
  database.db.exec('BEGIN');
  try {
    database.db
      .prepare('DELETE FROM user_identities WHERE user_id = ? AND provider = ?')
      .run(userId, provider);

    if (user.auth_provider === provider && remaining.length > 0) {
      const nextPrimary = remaining[0];
      database.db
        .prepare(`
          UPDATE users
          SET auth_provider = ?,
              provider_subject = ?,
              updated_at = datetime('now')
          WHERE id = ?
        `)
        .run(nextPrimary.provider, nextPrimary.provider_subject, userId);
    }
    database.db.exec('COMMIT');
  } catch (err) {
    database.db.exec('ROLLBACK');
    throw err;
  }

  return database.db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(userId) as unknown as UserRow;
}

export function peekOidcStateMode(state: string): 'login' | 'link' {
  return pendingOidcStates.get(state)?.mode ?? 'login';
}

export async function startOidcFlow(
  config: AppConfig,
  provider: OidcProviderConfig,
  options?: { mode?: 'login' | 'link'; linkUserId?: number },
): Promise<string> {
  const now = Date.now();
  for (const [k, v] of pendingOidcStates.entries()) {
    if (now - v.createdAt > 10 * 60 * 1000) pendingOidcStates.delete(k);
  }

  const doc = await fetchOidcDiscovery(provider);
  const state = randomToken(24);
  const nonce = randomToken(24);
  const codeVerifier = randomToken(32);
  const codeChallenge = sha256Base64Url(codeVerifier);

  pendingOidcStates.set(state, {
    providerId: provider.id,
    mode: options?.mode ?? 'login',
    linkUserId: options?.linkUserId,
    codeVerifier,
    nonce,
    createdAt: now,
  });

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: provider.clientId,
    redirect_uri: getOidcCallbackUrl(config, provider.id),
    scope: provider.scopes,
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  return `${doc.authorization_endpoint}?${params.toString()}`;
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const parts = jwt.split('.');
  if (parts.length < 2) throw new Error('无效的 ID Token');
  const json = Buffer.from(parts[1], 'base64url').toString('utf8');
  return JSON.parse(json) as Record<string, unknown>;
}

function isEmailTrustedForMerge(providerId: string, claims: Record<string, unknown>): boolean {
  const raw = claims.email_verified;
  if (raw === false || raw === 'false' || raw === 0) return false;
  if (providerId === 'google') {
    return raw === true || raw === 'true';
  }
  // Authentik is a self-hosted private IdP; allow when email_verified is true or omitted, block explicit false
  return true;
}

export function resolveOidcLoginUser(
  database: AppDatabase,
  config: AppConfig,
  provider: OidcProviderConfig,
  profile: OidcUserProfile,
): { user: UserRow; mergedByEmail: boolean } {
  const email = profile.email ? profile.email.trim().toLowerCase() : null;
  const preferredUsername = (
    profile.preferredUsername ||
    (email ? email.split('@')[0] : '') ||
    `${provider.id}_${profile.sub.slice(0, 8)}`
  )
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '_');
  const displayName = (profile.displayName || preferredUsername || 'User').trim();

  // 1. Existing identity in user_identities
  const identity = database.db
    .prepare('SELECT * FROM user_identities WHERE provider = ? AND provider_subject = ?')
    .get(provider.id, profile.sub) as unknown as UserIdentityRow | undefined;

  if (identity) {
    database.db
      .prepare(`
        UPDATE user_identities
        SET email = COALESCE(?, email),
            display_name = ?
        WHERE id = ?
      `)
      .run(email, displayName, identity.id);

    database.db
      .prepare(`
        UPDATE users
        SET email = COALESCE(email, ?),
            avatar_url = COALESCE(?, avatar_url),
            updated_at = datetime('now')
        WHERE id = ?
      `)
      .run(email, profile.avatarUrl, identity.user_id);

    const existingUser = database.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(identity.user_id) as unknown as UserRow | undefined;
    if (existingUser) {
      return { user: existingUser, mergedByEmail: false };
    }
  }

  // 1b. Legacy fallback: users table direct match (backfill into user_identities)
  const byLegacySub = database.db
    .prepare('SELECT * FROM users WHERE auth_provider = ? AND provider_subject = ?')
    .get(provider.id, profile.sub) as unknown as UserRow | undefined;

  if (byLegacySub) {
    database.db
      .prepare(`
        INSERT OR IGNORE INTO user_identities (user_id, provider, provider_subject, email, display_name)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(byLegacySub.id, provider.id, profile.sub, email, displayName);

    database.db
      .prepare(`
        UPDATE users
        SET email = COALESCE(email, ?),
            avatar_url = COALESCE(?, avatar_url),
            updated_at = datetime('now')
        WHERE id = ?
      `)
      .run(email, profile.avatarUrl, byLegacySub.id);

    const refreshed = database.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(byLegacySub.id) as unknown as UserRow;
    return { user: refreshed, mergedByEmail: false };
  }

  // 2. Auto-merge by verified email across non-local OIDC accounts (Authentik <-> Google)
  if (email && profile.emailVerified) {
    const emailMatch = database.db
      .prepare(`
        SELECT u.*
        FROM users u
        LEFT JOIN user_identities ui ON ui.user_id = u.id
        WHERE u.auth_provider != 'local'
          AND (lower(u.email) = ? OR lower(ui.email) = ?)
        ORDER BY u.id ASC
        LIMIT 1
      `)
      .get(email, email) as unknown as UserRow | undefined;

    if (emailMatch) {
      const sameProvider = database.db
        .prepare('SELECT * FROM user_identities WHERE user_id = ? AND provider = ?')
        .get(emailMatch.id, provider.id) as unknown as UserIdentityRow | undefined;

      if (sameProvider && sameProvider.provider_subject !== profile.sub) {
        throw new Error(
          `该邮箱对应的账号已绑定其他 ${provider.name} 账号，请使用原有方式登录后在设置中管理绑定`,
        );
      }

      if (!sameProvider) {
        database.db
          .prepare(`
            INSERT INTO user_identities (user_id, provider, provider_subject, email, display_name)
            VALUES (?, ?, ?, ?, ?)
          `)
          .run(emailMatch.id, provider.id, profile.sub, email, displayName);
      }

      database.db
        .prepare(`
          UPDATE users
          SET email = COALESCE(email, ?),
              avatar_url = COALESCE(avatar_url, ?),
              updated_at = datetime('now')
          WHERE id = ?
        `)
        .run(email, profile.avatarUrl, emailMatch.id);

      logger.info('oidc', `${provider.id} 登录通过同邮箱 (${email}) 自动合并到已有账号: ${emailMatch.username}`);
      const refreshed = database.db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(emailMatch.id) as unknown as UserRow;
      return { user: refreshed, mergedByEmail: true };
    }
  }

  // 3. Check whether new user registration is allowed for this OIDC provider
  const isFirst = getUserCount(database) === 0;
  if (!isFirst && !provider.allowRegister) {
    throw new Error(`管理员已禁止通过 ${provider.name} 注册新账号`);
  }

  let candidate = preferredUsername.slice(0, 28) || 'user';
  let suffix = 1;
  while (database.db.prepare('SELECT id FROM users WHERE username = ?').get(candidate)) {
    candidate = `${preferredUsername.slice(0, 22)}_${suffix++}`;
  }

  database.db.exec('BEGIN');
  let newUserId: number;
  try {
    const inserted = database.db
      .prepare(`
        INSERT INTO users (
          username, email, display_name, avatar_url, auth_provider, provider_subject,
          is_admin, sync_interval_minutes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        candidate,
        email,
        displayName,
        profile.avatarUrl,
        provider.id,
        profile.sub,
        isFirst ? 1 : 0,
        config.defaultSyncIntervalMinutes,
      );
    newUserId = Number(inserted.lastInsertRowid);

    database.db
      .prepare(`
        INSERT INTO user_identities (user_id, provider, provider_subject, email, display_name)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(newUserId, provider.id, profile.sub, email, displayName);

    database.db.exec('COMMIT');
  } catch (err) {
    database.db.exec('ROLLBACK');
    throw err;
  }

  const created = database.db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(newUserId) as unknown as UserRow;
  return { user: created, mergedByEmail: false };
}

export function linkOidcIdentityToUser(
  database: AppDatabase,
  targetUserId: number,
  provider: OidcProviderConfig,
  profile: OidcUserProfile,
): UserRow {
  const user = database.db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(targetUserId) as unknown as UserRow | undefined;
  if (!user) {
    throw new Error('目标用户不存在');
  }
  if (user.auth_provider === 'local') {
    throw new Error('本地管理员兜底账号不支持绑定第三方 OIDC');
  }

  const email = profile.email ? profile.email.trim().toLowerCase() : null;
  const displayName = (profile.displayName || profile.preferredUsername || email || provider.name).trim();

  const existingBySub = database.db
    .prepare('SELECT * FROM user_identities WHERE provider = ? AND provider_subject = ?')
    .get(provider.id, profile.sub) as unknown as UserIdentityRow | undefined;

  if (existingBySub) {
    if (existingBySub.user_id !== targetUserId) {
      throw new Error(`该 ${provider.name} 账号已绑定到其他用户，无法重复绑定`);
    }
    database.db
      .prepare('UPDATE user_identities SET email = COALESCE(?, email), display_name = ? WHERE id = ?')
      .run(email, displayName, existingBySub.id);
    return database.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(targetUserId) as unknown as UserRow;
  }

  const existingProviderForUser = database.db
    .prepare('SELECT * FROM user_identities WHERE user_id = ? AND provider = ?')
    .get(targetUserId, provider.id) as unknown as UserIdentityRow | undefined;

  if (existingProviderForUser) {
    throw new Error(`当前账号已绑定其他 ${provider.name} 账号，请先解绑后再更换`);
  }

  database.db.exec('BEGIN');
  try {
    database.db
      .prepare(`
        INSERT INTO user_identities (user_id, provider, provider_subject, email, display_name)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(targetUserId, provider.id, profile.sub, email, displayName);

    if (!user.email && email) {
      database.db
        .prepare("UPDATE users SET email = ?, updated_at = datetime('now') WHERE id = ?")
        .run(email, targetUserId);
    }
    database.db.exec('COMMIT');
  } catch (err) {
    database.db.exec('ROLLBACK');
    throw err;
  }

  logger.info('oidc', `用户 ${user.username} 已手动绑定 ${provider.name} 登录方式`);
  return database.db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(targetUserId) as unknown as UserRow;
}

export async function completeOidcFlow(
  database: AppDatabase,
  config: AppConfig,
  provider: OidcProviderConfig,
  code: string,
  state: string,
  currentSessionUserId?: number,
): Promise<CompletedOidcResult> {
  const pending = pendingOidcStates.get(state);
  if (!pending || pending.providerId !== provider.id) {
    throw new Error('登录状态无效或已过期，请重新发起');
  }
  pendingOidcStates.delete(state);

  if (pending.mode === 'link') {
    if (!currentSessionUserId || currentSessionUserId !== pending.linkUserId) {
      throw new Error('当前登录会话已变更或失效，请重新发起账号绑定');
    }
  }

  const doc = await fetchOidcDiscovery(provider);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: getOidcCallbackUrl(config, provider.id),
    client_id: provider.clientId,
    client_secret: provider.clientSecret,
    code_verifier: pending.codeVerifier,
  });

  const tokenRes = await fetch(doc.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
  });
  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`OIDC Token 交换失败 (${tokenRes.status}): ${errText.slice(0, 200)}`);
  }

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    id_token?: string;
  };

  let claims: Record<string, unknown> = {};
  if (tokenData.id_token) {
    claims = decodeJwtPayload(tokenData.id_token);
    if (claims.nonce && claims.nonce !== pending.nonce) {
      throw new Error('OIDC Nonce 校验失败');
    }
    if (claims.aud) {
      const audList = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!audList.includes(provider.clientId)) {
        throw new Error('OIDC Client Audience 校验失败');
      }
    }
  }

  if (doc.userinfo_endpoint && tokenData.access_token) {
    const infoRes = await fetch(doc.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: 'application/json' },
    });
    if (infoRes.ok) {
      const userinfo = (await infoRes.json()) as Record<string, unknown>;
      claims = { ...claims, ...userinfo };
    }
  }

  const sub = String(claims.sub || '').trim();
  if (!sub) {
    throw new Error('OIDC 未返回用户标识 (sub)');
  }

  const email = claims.email ? String(claims.email).trim().toLowerCase() : null;
  const preferredUsername = String(
    claims.preferred_username || (email ? email.split('@')[0] : '') || `${provider.id}_${sub.slice(0, 8)}`,
  )
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '_');
  const displayName = String(claims.name || claims.preferred_username || email || preferredUsername).trim();
  const avatarUrl = claims.picture ? String(claims.picture) : null;

  const profile: OidcUserProfile = {
    sub,
    email,
    emailVerified: isEmailTrustedForMerge(provider.id, claims),
    preferredUsername,
    displayName,
    avatarUrl,
  };

  if (pending.mode === 'link') {
    const linkedUser = linkOidcIdentityToUser(database, pending.linkUserId!, provider, profile);
    return { user: linkedUser, mode: 'link' };
  }

  const { user, mergedByEmail } = resolveOidcLoginUser(database, config, provider, profile);
  return { user, mode: 'login', mergedByEmail };
}

export interface AuthedRequest extends Request {
  user?: UserRow;
}

export function attachAuthMiddleware(database: AppDatabase, config: AppConfig) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (!token) {
      next();
      return;
    }
    const user = getUserFromSessionToken(database, token);
    if (!user) {
      clearSessionCookie(req, res, config);
      next();
      return;
    }
    if (user.auth_provider === 'local' && !config.allowLocalAuthEnv) {
      deleteSession(database, token);
      clearSessionCookie(req, res, config);
      next();
      return;
    }
    req.user = user;
    next();
  };
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: '请先登录' });
    return;
  }
  next();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: '请先登录' });
    return;
  }
  if (!req.user.is_admin) {
    res.status(403).json({ error: '需要管理员权限' });
    return;
  }
  next();
}
