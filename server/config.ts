import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export interface OidcProviderConfig {
  id: 'authentik' | 'google';
  name: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  enabled: boolean;
  allowRegister: boolean;
}

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  posterDir: string;
  publicUrl: string;
  appSecret: string;
  cookieSecure: 'auto' | boolean;
  defaultSyncIntervalMinutes: number;
  allowLocalAuthEnv: boolean;
  resetLocalAdminPassword?: string;
  resetLocalAdminUsername?: string;
  tmdbApiKeyEnv: string;
  envOidcDefaults: {
    authentik?: Omit<OidcProviderConfig, 'id'>;
    google?: Omit<OidcProviderConfig, 'id'>;
  };
}

function parseBool(val: string | undefined, defaultVal: boolean): boolean {
  if (val === undefined || val === '') return defaultVal;
  return ['1', 'true', 'yes', 'on'].includes(val.trim().toLowerCase());
}

function loadOrCreateSecret(dataDir: string, envSecret?: string): string {
  if (envSecret && envSecret.trim().length >= 16) {
    return envSecret.trim();
  }
  const secretPath = path.join(dataDir, '.app_secret');
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  return generated;
}

export function loadConfig(): AppConfig {
  const dataDir = path.resolve(process.env.DATA_DIR || './data');
  const posterDir = path.join(dataDir, 'posters');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(posterDir, { recursive: true });

  const port = Number(process.env.PORT || 3080);
  const host = process.env.HOST || '0.0.0.0';
  const publicUrl = (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  const appSecret = loadOrCreateSecret(dataDir, process.env.APP_SECRET);
  const cookieSecureEnv = process.env.COOKIE_SECURE?.trim();
  const cookieSecure: 'auto' | boolean = cookieSecureEnv
    ? parseBool(cookieSecureEnv, false)
    : 'auto';

  const envOidcDefaults: AppConfig['envOidcDefaults'] = {};

  if (process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET) {
    envOidcDefaults.authentik = {
      name: process.env.OIDC_NAME?.trim() || 'Authentik',
      issuer: process.env.OIDC_ISSUER.trim().replace(/\/+$/, ''),
      clientId: process.env.OIDC_CLIENT_ID.trim(),
      clientSecret: process.env.OIDC_CLIENT_SECRET.trim(),
      scopes: process.env.OIDC_SCOPES?.trim() || 'openid profile email',
      enabled: true,
      allowRegister: true,
    };
  }

  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    envOidcDefaults.google = {
      name: 'Google',
      issuer: 'https://accounts.google.com',
      clientId: process.env.GOOGLE_CLIENT_ID.trim(),
      clientSecret: process.env.GOOGLE_CLIENT_SECRET.trim(),
      scopes: 'openid profile email',
      enabled: true,
      allowRegister: true,
    };
  }

  return {
    port,
    host,
    dataDir,
    dbPath: path.join(dataDir, 'emby-trakt.db'),
    posterDir,
    publicUrl,
    appSecret,
    cookieSecure,
    defaultSyncIntervalMinutes: Math.max(1, Number(process.env.SYNC_INTERVAL_MINUTES || 10)),
    allowLocalAuthEnv: parseBool(process.env.ALLOW_LOCAL_AUTH, true),
    resetLocalAdminPassword: (process.env.RESET_LOCAL_ADMIN_PASSWORD || '').trim() || undefined,
    resetLocalAdminUsername: (process.env.RESET_LOCAL_ADMIN_USERNAME || '').trim() || undefined,
    tmdbApiKeyEnv: (process.env.TMDB_API_KEY || '').trim(),
    envOidcDefaults,
  };
}
