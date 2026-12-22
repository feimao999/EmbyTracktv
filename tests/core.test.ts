import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AppDatabase } from '../server/db.js';
import { AppConfig, OidcProviderConfig } from '../server/config.js';
import { createApp } from '../server/index.js';
import {
  createSession,
  linkOidcIdentityToUser,
  resolveOidcLoginUser,
  SESSION_COOKIE_NAME,
} from '../server/auth.js';
import { cleanupImageCache, getImageCacheStats } from '../server/images.js';
import { encryptSecret, decryptSecret, hashPassword, verifyPassword } from '../server/crypto.js';

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'embylog-test-'));
}

async function startServer(app: http.RequestListener): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

class CookieJarClient {
  private cookie = '';

  constructor(private readonly baseUrl: string) {}

  async request(p: string, init: RequestInit = {}): Promise<{ status: number; json: any; text: string }> {
    const headers: Record<string, string> = {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...((init.headers as Record<string, string>) || {}),
    };
    const res = await fetch(`${this.baseUrl}${p}`, { ...init, headers });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      this.cookie = setCookie.split(';')[0];
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json
    }
    return { status: res.status, json, text };
  }
}

test('crypto helpers encrypt/decrypt and hash passwords securely', () => {
  const secret = 'test-super-secret-key-32-chars-minimum';
  const enc = encryptSecret('emby-token-abc', secret);
  assert.notEqual(enc, 'emby-token-abc');
  assert.equal(decryptSecret(enc, secret), 'emby-token-abc');

  const pwHash = hashPassword('MyPass123!');
  assert.equal(verifyPassword('MyPass123!', pwHash), true);
  assert.equal(verifyPassword('WrongPass', pwHash), false);
});

test('end-to-end v1.3: 10m default sync, no history import, server edit, user delete cascade, Resume order & Latest', async () => {
  const tempDir = createTempDir();
  const posterDir = path.join(tempDir, 'posters');
  fs.mkdirSync(posterDir, { recursive: true });

  let emby1MoviePlayCount = 1;
  let emby1MovieLastPlayed = '2026-12-10T13:00:00.000Z';

  const mockEmby1 = await startServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (url.pathname.includes('/Images/')) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return;
    }

    res.setHeader('Content-Type', 'application/json');

    if (url.pathname === '/emby/Users/AuthenticateByName' && req.method === 'POST') {
      res.end(JSON.stringify({ AccessToken: 'tok-emby-1', User: { Id: 'u1', Name: 'AdminEmby' } }));
      return;
    }
    if (url.pathname === '/emby/System/Info/Public') {
      res.end(JSON.stringify({ ServerName: 'LocalNAS' }));
      return;
    }
    if (url.pathname === '/emby/Users/u1/Views') {
      res.end(
        JSON.stringify({
          Items: [
            { Id: 'lib1', Name: '电影库', CollectionType: 'movies' },
            { Id: 'lib2', Name: '美剧库', CollectionType: 'tvshows' },
            { Id: 'lib3', Name: '动漫库', CollectionType: 'tvshows' },
          ],
        }),
      );
      return;
    }
    if (url.pathname === '/emby/Users/u1/Items/Latest') {
      const parentId = url.searchParams.get('ParentId');
      if (parentId === 'lib1') {
        res.end(
          JSON.stringify([
            {
              Id: 'latest-mov-1',
              Name: '沙丘2',
              Type: 'Movie',
              ProductionYear: 2024,
              DateCreated: '2026-12-12T08:00:00.000Z',
              ProviderIds: { Tmdb: '693134' },
            },
          ]),
        );
        return;
      }
      res.end(JSON.stringify([]));
      return;
    }
    if (url.pathname === '/emby/Users/u1/Items/Resume') {
      const parentId = url.searchParams.get('ParentId');
      // Emby returns MOST RECENT FIRST (index 0: 狼与香辛料 with NO LastPlayedDate, index 1: 名侦探柯南 with old date!)
      const spice = {
        Id: 'res-spice',
        Name: '新的城镇与思念',
        Type: 'Episode',
        SeriesId: 'ser-spice',
        SeriesName: '狼与香辛料',
        ParentIndexNumber: 1,
        IndexNumber: 14,
        RunTimeTicks: 24 * 60 * 10_000_000,
        UserData: { Played: false, PlayedPercentage: 0 }, // No LastPlayedDate!
      };
      const conan = {
        Id: 'res-conan',
        Name: '最后一舞',
        Type: 'Episode',
        SeriesId: 'ser-conan',
        SeriesName: '名侦探柯南',
        ParentIndexNumber: 1,
        IndexNumber: 1152,
        RunTimeTicks: 25 * 60 * 10_000_000,
        UserData: { Played: false, PlayedPercentage: 0, LastPlayedDate: '2026-12-05T10:00:00.000Z' },
      };
      if (!parentId || parentId === 'lib3') {
        res.end(JSON.stringify({ Items: [spice, conan] }));
        return;
      }
      res.end(JSON.stringify({ Items: [] }));
      return;
    }
    if (url.pathname === '/emby/Users/u1/Items') {
      const parentId = url.searchParams.get('ParentId');
      const types = url.searchParams.get('IncludeItemTypes');
      if (types === 'Series') {
        if (parentId === 'lib2') {
          res.end(
            JSON.stringify({
              Items: [
                {
                  Id: 'ser-bb-1',
                  Name: '绝命毒师',
                  Type: 'Series',
                  ProductionYear: 2008,
                  Genres: ['剧情', '犯罪'],
                  ProviderIds: { Tmdb: '1396' },
                },
              ],
              TotalRecordCount: 1,
            }),
          );
          return;
        }
        if (parentId === 'lib3') {
          res.end(
            JSON.stringify({
              Items: [
                {
                  Id: 'ser-spice',
                  Name: '狼与香辛料',
                  Type: 'Series',
                  ProductionYear: 2024,
                  Genres: ['动画'],
                  ProviderIds: { Tmdb: '229676' },
                },
                {
                  Id: 'ser-conan',
                  Name: '名侦探柯南',
                  Type: 'Series',
                  ProductionYear: 1996,
                  Genres: ['动画', '悬疑'],
                  ProviderIds: { Tmdb: '30983' },
                },
              ],
              TotalRecordCount: 2,
            }),
          );
          return;
        }
        res.end(JSON.stringify({ Items: [], TotalRecordCount: 0 }));
        return;
      }

      if (parentId === 'lib1') {
        res.end(
          JSON.stringify({
            Items: [
              {
                Id: 'mov-1',
                Name: '盗梦空间',
                Type: 'Movie',
                ProductionYear: 2010,
                RunTimeTicks: 148 * 60 * 10_000_000,
                Genres: ['科幻', '动作'],
                ProviderIds: { Tmdb: '27205' },
                UserData: {
                  Played: true,
                  PlayCount: emby1MoviePlayCount,
                  LastPlayedDate: emby1MovieLastPlayed,
                },
              },
            ],
            TotalRecordCount: 1,
          }),
        );
        return;
      }
      if (parentId === 'lib2') {
        res.end(
          JSON.stringify({
            Items: [
              {
                Id: 'ep-bb-1',
                Name: '试播集',
                Type: 'Episode',
                SeriesId: 'ser-bb-1',
                SeriesName: '绝命毒师',
                ParentIndexNumber: 1,
                IndexNumber: 1,
                RunTimeTicks: 58 * 60 * 10_000_000,
                UserData: {
                  Played: true,
                  PlayCount: 1,
                  LastPlayedDate: '2026-12-11T12:00:00.000Z',
                },
              },
            ],
            TotalRecordCount: 1,
          }),
        );
        return;
      }
      if (parentId === 'lib3') {
        res.end(
          JSON.stringify({
            Items: [
              {
                Id: 'ep-spice-13',
                Name: '狼与甜食',
                Type: 'Episode',
                SeriesId: 'ser-spice',
                SeriesName: '狼与香辛料',
                ParentIndexNumber: 1,
                IndexNumber: 13,
                RunTimeTicks: 24 * 60 * 10_000_000,
                UserData: {
                  Played: true,
                  PlayCount: 1,
                  LastPlayedDate: '2026-12-12T10:30:00.000Z', // Most recent watch!
                },
              },
            ],
            TotalRecordCount: 1,
          }),
        );
        return;
      }
    }
    if (url.pathname === '/emby/Shows/NextUp') {
      res.end(JSON.stringify({ Items: [] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    dataDir: tempDir,
    dbPath: path.join(tempDir, 'test.db'),
    posterDir,
    publicUrl: 'https://watch.example.com',
    appSecret: 'unit-test-secret-value-at-least-32-chars',
    cookieSecure: 'auto',
    defaultSyncIntervalMinutes: 10,
    allowLocalAuthEnv: true,
    tmdbApiKeyEnv: '',
    envOidcDefaults: {},
  };

  const database = new AppDatabase(config.dbPath);
  const app = createApp(database, config);
  const { server: appServer, baseUrl } = await startServer(app);

  try {
    const admin = new CookieJarClient(baseUrl);

    // 1. Health & version check
    const health = await admin.request('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.version, '1.8.0');

    // 2. Register local admin
    const reg = await admin.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'password123', displayName: '管理员' }),
    });
    assert.equal(reg.status, 201);
    const localAdminId = reg.json.user.id;

    // Add a second OIDC admin so admin count > 1, then verify local admin STILL cannot be revoked!
    const oidcInsert = database.db
      .prepare(`
        INSERT INTO users (username, display_name, auth_provider, provider_subject, is_admin, sync_interval_minutes)
        VALUES ('feimao', 'Feimao', 'authentik', 'sub-1', 1, 10)
      `)
      .run();
    const oidcUserId = Number(oidcInsert.lastInsertRowid);

    const revokeLocal = await admin.request(`/api/auth/admin/users/${localAdminId}`, {
      method: 'PATCH',
      body: JSON.stringify({ isAdmin: false }),
    });
    assert.equal(revokeLocal.status, 400);
    assert.match(revokeLocal.json.error, /本地管理员权限不可撤销/);

    // Cannot delete self
    const delSelf = await admin.request(`/api/auth/admin/users/${localAdminId}`, { method: 'DELETE' });
    assert.equal(delSelf.status, 400);

    // 3. Global sync interval defaults to 10 and can be updated by admin
    const me = await admin.request('/api/auth/me');
    assert.equal(me.json.adminSettings.syncIntervalMinutes, 10);

    const setIntervalRes = await admin.request('/api/auth/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ syncIntervalMinutes: 30 }),
    });
    assert.equal(setIntervalRes.status, 200);
    assert.equal(setIntervalRes.json.syncIntervalMinutes, 30);

    // 4. Add Emby server -> baseline only (NO past history imported!)
    const add = await admin.request('/api/servers', {
      method: 'POST',
      body: JSON.stringify({
        authMode: 'user_token',
        baseUrl: mockEmby1.baseUrl,
        name: '家里NAS',
        username: 'AdminEmby',
        password: 'pw',
      }),
    });
    assert.equal(add.status, 201);
    const srvId = add.json.server.id;

    const syncRes = await admin.request(`/api/servers/${srvId}/sync?wait=true`, { method: 'POST' });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.json.result.eventsAdded, 0); // Past Emby history is NOT imported!
    assert.equal(syncRes.json.result.latestCount, 1);

    // Edit existing server name & baseUrl
    const editRes = await admin.request(`/api/servers/${srvId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: '客厅主服', baseUrl: mockEmby1.baseUrl, enabled: true }),
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.json.server.name, '客厅主服');

    // Async sync returns 202 immediately without blocking!
    const asyncSync = await admin.request('/api/servers/sync-all', { method: 'POST' });
    assert.equal(asyncSync.status, 202);
    assert.equal(asyncSync.json.started, true);
    await admin.request(`/api/servers/${srvId}/sync?wait=true`, { method: 'POST' });

    // 5. Verify Resume native order (狼与香辛料 MUST be #1 before 名侦探柯南!) + Latest!
    const dash = await admin.request('/api/dashboard?tzOffset=480');
    assert.equal(dash.status, 200);
    assert.equal(dash.json.summary.totalWatches, 0);
    assert.equal(dash.json.upNext.length, 2);
    assert.equal(dash.json.upNext[0].seriesTitle, '狼与香辛料');
    assert.equal(dash.json.upNext[1].seriesTitle, '名侦探柯南');

    assert.equal(dash.json.latest.length, 1);
    assert.equal(dash.json.latest[0].title, '沙丘2');
    assert(dash.json.latest[0].posterUrl);

    // 6. Verify lazy on-demand image caching works with content-hashed version query (?v=...)
    assert.match(dash.json.upNext[0].posterUrl, /\?v=[a-f0-9]{12}$/);
    assert.match(dash.json.latest[0].posterUrl, /\?v=[a-f0-9]{12}$/);
    const posterResp = await admin.request(dash.json.upNext[0].posterUrl);
    assert.equal(posterResp.status, 200);
    const latestPosterResp = await admin.request(dash.json.latest[0].posterUrl);
    assert.equal(latestPosterResp.status, 200);

    // 7. New watch / rewatch AFTER binding IS recorded cleanly with date & availableYears
    emby1MoviePlayCount = 2;
    emby1MovieLastPlayed = '2026-12-12T11:00:00.000Z';
    const rewatchSync = await admin.request(`/api/servers/${srvId}/sync?wait=true`, { method: 'POST' });
    assert.equal(rewatchSync.json.result.eventsAdded, 1);

    const hist = await admin.request('/api/history?tzOffset=480');
    assert.equal(hist.status, 200);
    assert.equal(hist.json.total, 1);
    assert.deepEqual(hist.json.availableYears, ['2026']);

    const stats = await admin.request('/api/stats?year=all&tzOffset=480');
    assert.equal(stats.status, 200);
    assert.equal(stats.json.highlights.longestStreak.days, 1);
    assert.equal(stats.json.highlights.bingeDay.date, '2026-12-12');
    assert.equal(stats.json.highlights.rewatchCount, 1);
    assert.equal(stats.json.weekdays.length, 7);
    assert.equal(stats.json.hours.length, 24);
    assert(stats.json.peakHourRange);
    assert.equal(stats.json.decades[0].label, '2010s');
    assert(Array.isArray(stats.json.topShowsByEpisodes));
    assert(Array.isArray(stats.json.topShowsByMinutes));

    // 8. Deleting another user wipes all their servers & watch events cleanly
    const mediaRow = database.db.prepare('SELECT id FROM media_items LIMIT 1').get() as { id: number };
    database.db
      .prepare(`
        INSERT INTO watch_events (user_id, media_item_id, server_name, library_name, watched_at, date_known, runtime_minutes, source)
        VALUES (?, ?, 'OtherSrv', '电影', '2026-12-12T12:00:00.000Z', 1, 120, 'emby_poll')
      `)
      .run(oidcUserId, mediaRow.id);

    const delOther = await admin.request(`/api/auth/admin/users/${oidcUserId}`, { method: 'DELETE' });
    assert.equal(delOther.status, 200);
    assert.equal(delOther.json.deletedWatchEvents, 1);
    const leftover = database.db
      .prepare('SELECT COUNT(*) as cnt FROM watch_events WHERE user_id = ?')
      .get(oidcUserId) as { cnt: number };
    assert.equal(leftover.cnt, 0);
  } finally {
    appServer.close();
    mockEmby1.server.close();
    database.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('v1.5 security: local admin cannot be deleted, restart clears sessions, env reset & recreate work', async () => {
  const tempDir = createTempDir();
  const posterDir = path.join(tempDir, 'posters');
  fs.mkdirSync(posterDir, { recursive: true });

  const baseConfig: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    dataDir: tempDir,
    dbPath: path.join(tempDir, 'sec.db'),
    posterDir,
    publicUrl: 'https://watch.example.com',
    appSecret: 'unit-test-secret-value-at-least-32-chars',
    cookieSecure: 'auto',
    defaultSyncIntervalMinutes: 10,
    allowLocalAuthEnv: true,
    tmdbApiKeyEnv: '',
    envOidcDefaults: {},
  };

  const database = new AppDatabase(baseConfig.dbPath);

  // Boot 1: register local admin, promote an OIDC admin, verify OIDC admin cannot delete local admin
  const app1 = createApp(database, baseConfig);
  const srv1 = await startServer(app1);
  let savedLocalCookie = '';
  try {
    const localClient = new CookieJarClient(srv1.baseUrl);
    const reg = await localClient.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'oldpassword' }),
    });
    assert.equal(reg.status, 201);
    const localId = reg.json.user.id;

    // Insert an OIDC admin and give them a session
    const ins = database.db
      .prepare(`
        INSERT INTO users (username, display_name, auth_provider, provider_subject, is_admin, sync_interval_minutes)
        VALUES ('oidcadmin', 'OIDC Admin', 'authentik', 'sub-oidc-admin', 1, 10)
      `)
      .run();
    const oidcAdminId = Number(ins.lastInsertRowid);
    const oidcSession = createSession(database, oidcAdminId);

    const delLocalRes = await fetch(`${srv1.baseUrl}/api/auth/admin/users/${localId}`, {
      method: 'DELETE',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${oidcSession.token}` },
    });
    assert.equal(delLocalRes.status, 400);
    const delLocalJson = (await delLocalRes.json()) as { error: string };
    assert.match(delLocalJson.error, /本地管理员账号不可删除/);

    // Verify local client is currently logged in and capture a fresh token to test restart wipe
    const me1 = await localClient.request('/api/auth/me');
    assert.equal(me1.status, 200);
    const extraLocalSess = createSession(database, localId);
    savedLocalCookie = `${SESSION_COOKIE_NAME}=${extraLocalSess.token}`;
  } finally {
    srv1.server.close();
  }

  // Boot 2 (simulated Docker restart with ALLOW_LOCAL_AUTH=false): all sessions wiped + local auth rejected
  const app2 = createApp(database, { ...baseConfig, allowLocalAuthEnv: false });
  const srv2 = await startServer(app2);
  try {
    const meAfterRestart = await fetch(`${srv2.baseUrl}/api/auth/me`, {
      headers: { Cookie: savedLocalCookie },
    });
    assert.equal(meAfterRestart.status, 401);
    assert.equal(meAfterRestart.headers.get('cache-control'), 'no-store');

    // Even if a local session were manually inserted while ALLOW_LOCAL_AUTH=false, middleware rejects it
    const localRow = database.db
      .prepare("SELECT id FROM users WHERE auth_provider = 'local'")
      .get() as { id: number };
    const sneak = createSession(database, localRow.id);
    const meSneak = await fetch(`${srv2.baseUrl}/api/auth/me`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sneak.token}` },
    });
    assert.equal(meSneak.status, 401);
  } finally {
    srv2.server.close();
  }

  // Boot 3 (env password reset on existing local admin)
  const app3 = createApp(database, {
    ...baseConfig,
    allowLocalAuthEnv: true,
    resetLocalAdminPassword: 'newpassword123',
    resetLocalAdminUsername: 'rootadmin',
  });
  const srv3 = await startServer(app3);
  try {
    const c = new CookieJarClient(srv3.baseUrl);
    const oldLogin = await c.request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'oldpassword' }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await c.request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'rootadmin', password: 'newpassword123' }),
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.json.user.isAdmin, true);

    // Verify cookieSecure='auto': plain HTTP request must NOT set Secure flag even when PUBLIC_URL is https://
    const rawHttpLogin = await fetch(`${srv3.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'rootadmin', password: 'newpassword123' }),
    });
    const httpCookie = rawHttpLogin.headers.get('set-cookie') || '';
    assert.equal(httpCookie.includes('Secure'), false);

    // Verify cookieSecure='auto': proxied HTTPS request DOES set Secure flag
    const rawHttpsLogin = await fetch(`${srv3.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify({ username: 'rootadmin', password: 'newpassword123' }),
    });
    const httpsCookie = rawHttpsLogin.headers.get('set-cookie') || '';
    assert.equal(httpsCookie.includes('Secure'), true);
  } finally {
    srv3.server.close();
  }

  // Boot 4 (simulate legacy DB where local admin was previously deleted -> env reset recreates it!)
  database.db.prepare("DELETE FROM users WHERE auth_provider = 'local'").run();
  const app4 = createApp(database, {
    ...baseConfig,
    allowLocalAuthEnv: true,
    resetLocalAdminPassword: 'recoveredpass',
  });
  const srv4 = await startServer(app4);
  try {
    const c = new CookieJarClient(srv4.baseUrl);
    const loginRecovered = await c.request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'recoveredpass' }),
    });
    assert.equal(loginRecovered.status, 200);
    assert.equal(loginRecovered.json.user.authProvider, 'local');
    assert.equal(loginRecovered.json.user.isAdmin, true);
  } finally {
    srv4.server.close();
    database.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('v1.6 multi-identity: same-email auto-merge, manual OIDC linking, and safe unlinking', async () => {
  const tempDir = createTempDir();
  const posterDir = path.join(tempDir, 'posters');
  fs.mkdirSync(posterDir, { recursive: true });

  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    dataDir: tempDir,
    dbPath: path.join(tempDir, 'identities.db'),
    posterDir,
    publicUrl: 'https://watch.example.com',
    appSecret: 'unit-test-secret-value-at-least-32-chars',
    cookieSecure: 'auto',
    defaultSyncIntervalMinutes: 10,
    allowLocalAuthEnv: true,
    tmdbApiKeyEnv: '',
    envOidcDefaults: {},
  };

  const authentikProvider: OidcProviderConfig = {
    id: 'authentik',
    name: 'Authentik',
    issuer: 'https://auth.example.com/application/o/emby',
    clientId: 'authk-id',
    clientSecret: 'authk-sec',
    scopes: 'openid profile email',
    enabled: true,
    allowRegister: true,
  };

  const googleProvider: OidcProviderConfig = {
    id: 'google',
    name: 'Google',
    issuer: 'https://accounts.google.com',
    clientId: 'google-id',
    clientSecret: 'google-sec',
    scopes: 'openid profile email',
    enabled: true,
    allowRegister: false, // New Google registrations disabled!
  };

  const database = new AppDatabase(config.dbPath);
  const app = createApp(database, config);
  const srv = await startServer(app);

  try {
    // 1. Register local admin first
    const localClient = new CookieJarClient(srv.baseUrl);
    const reg = await localClient.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'password123' }),
    });
    assert.equal(reg.status, 201);
    const localUserId = reg.json.user.id;

    // 2. Authentik user signs up with alice@example.com
    const authkRes = resolveOidcLoginUser(database, config, authentikProvider, {
      sub: 'authk-sub-alice',
      email: 'Alice@Example.com',
      emailVerified: true,
      preferredUsername: 'alice',
      displayName: 'Alice',
      avatarUrl: null,
    });
    assert.equal(authkRes.mergedByEmail, false);
    const aliceId = authkRes.user.id;

    // Promote Alice to admin
    database.db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(aliceId);

    // 3. Same email logs in via Google (even though google.allowRegister === false!) -> auto-merges into Alice!
    const googleRes = resolveOidcLoginUser(database, config, googleProvider, {
      sub: 'google-sub-alice',
      email: 'alice@example.com',
      emailVerified: true,
      preferredUsername: 'alice',
      displayName: 'Alice Google',
      avatarUrl: 'https://example.com/avatar.png',
    });
    assert.equal(googleRes.mergedByEmail, true);
    assert.equal(googleRes.user.id, aliceId);
    assert.equal(googleRes.user.is_admin, 1);

    // 4. Stranger with different Google email is STILL blocked because google.allowRegister === false
    assert.throws(
      () =>
        resolveOidcLoginUser(database, config, googleProvider, {
          sub: 'google-sub-stranger',
          email: 'stranger@gmail.com',
          emailVerified: true,
          preferredUsername: 'stranger',
          displayName: 'Stranger',
          avatarUrl: null,
        }),
      /管理员已禁止/,
    );

    // 5. Verify GET /api/auth/me exposes both bound identities
    const aliceSession = createSession(database, aliceId);
    const aliceHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${aliceSession.token}` };
    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, { headers: aliceHeaders });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as {
      user: { identities: Array<{ provider: string; email: string | null }> };
      availableOidcProviders: Array<{ id: string; enabled: boolean }>;
    };
    assert.equal(meJson.user.identities.length, 2);
    assert.deepEqual(
      meJson.user.identities.map((i) => i.provider),
      ['authentik', 'google'],
    );
    assert.equal(meJson.availableOidcProviders.length, 2);

    // 6. Unlink primary provider (authentik) -> succeeds and promotes google as primary on users row
    const unlinkAuthk = await fetch(`${srv.baseUrl}/api/auth/identities/authentik`, {
      method: 'DELETE',
      headers: aliceHeaders,
    });
    assert.equal(unlinkAuthk.status, 200);
    const unlinkAuthkJson = (await unlinkAuthk.json()) as {
      user: { authProvider: string; identities: Array<{ provider: string }> };
    };
    assert.equal(unlinkAuthkJson.user.authProvider, 'google');
    assert.equal(unlinkAuthkJson.user.identities.length, 1);

    // 7. Unlinking the last remaining identity (google) MUST be blocked!
    const unlinkLast = await fetch(`${srv.baseUrl}/api/auth/identities/google`, {
      method: 'DELETE',
      headers: aliceHeaders,
    });
    assert.equal(unlinkLast.status, 400);
    const unlinkLastJson = (await unlinkLast.json()) as { error: string };
    assert.match(unlinkLastJson.error, /至少需要保留一种登录方式/);

    // 8. Manual link of Authentik with a DIFFERENT email back onto Alice works!
    const linked = linkOidcIdentityToUser(database, aliceId, authentikProvider, {
      sub: 'authk-sub-alice-alt',
      email: 'alice-work@company.com',
      emailVerified: true,
      preferredUsername: 'alice_work',
      displayName: 'Alice Work',
      avatarUrl: null,
    });
    assert.equal(linked.id, aliceId);

    // 9. Local fallback admin cannot bind OIDC
    assert.throws(
      () =>
        linkOidcIdentityToUser(database, localUserId, googleProvider, {
          sub: 'google-sub-local-try',
          email: 'admin@gmail.com',
          emailVerified: true,
          preferredUsername: 'admin',
          displayName: 'Admin',
          avatarUrl: null,
        }),
      /本地管理员兜底账号不支持绑定/,
    );
  } finally {
    srv.server.close();
    database.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('v1.7 image cache: TTL expiry, LRU cap, admin stats & manual clear', async () => {
  const tempDir = createTempDir();
  const posterDir = path.join(tempDir, 'posters');
  fs.mkdirSync(posterDir, { recursive: true });

  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    dataDir: tempDir,
    dbPath: path.join(tempDir, 'cache.db'),
    posterDir,
    publicUrl: 'https://watch.example.com',
    appSecret: 'unit-test-secret-value-at-least-32-chars',
    cookieSecure: 'auto',
    defaultSyncIntervalMinutes: 10,
    allowLocalAuthEnv: true,
    tmdbApiKeyEnv: '',
    envOidcDefaults: {},
  };

  const database = new AppDatabase(config.dbPath);
  const app = createApp(database, config);
  const srv = await startServer(app);

  try {
    const admin = new CookieJarClient(srv.baseUrl);
    const reg = await admin.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'password123' }),
    });
    assert.equal(reg.status, 201);

    // Seed two fake cached images: one 10 days old (expired), one 1 day old (fresh)
    const oldFile = '111111111111111111111111.jpg';
    const freshFile = '222222222222222222222222.jpg';
    const oldPath = path.join(posterDir, oldFile);
    const freshPath = path.join(posterDir, freshFile);
    fs.writeFileSync(oldPath, Buffer.alloc(4096, 1));
    fs.writeFileSync(freshPath, Buffer.alloc(2048, 2));

    const nowMs = Date.now();
    const tenDaysAgo = new Date(nowMs - 10 * 86_400_000);
    const oneDayAgo = new Date(nowMs - 1 * 86_400_000);
    fs.utimesSync(oldPath, tenDaysAgo, tenDaysAgo);
    fs.utimesSync(freshPath, oneDayAgo, oneDayAgo);

    // Insert a media_items row pointing to oldFile (with poster_source_json intact)
    database.db
      .prepare(`
        INSERT INTO media_items (canonical_key, media_type, title, poster_path, poster_source_json)
        VALUES ('movie:cachetest', 'movie', 'Cache Test', ?, '{"serverId":1}')
      `)
      .run(oldFile);

    // Check admin stats before cleanup
    const statsBefore = await admin.request('/api/auth/admin/image-cache');
    assert.equal(statsBefore.status, 200);
    assert.equal(statsBefore.json.fileCount, 2);
    assert.equal(statsBefore.json.totalBytes, 6144);
    assert.equal(statsBefore.json.ttlDays, 7);
    assert.equal(statsBefore.json.maxMb, 200);

    // Run normal TTL cleanup -> deletes oldFile, keeps freshFile, clears stale poster_path in DB
    const res = await cleanupImageCache(database, config, { nowMs });
    assert.equal(res.deletedCount, 1);
    assert.equal(res.remainingCount, 1);
    assert.equal(fs.existsSync(oldPath), false);
    assert.equal(fs.existsSync(freshPath), true);

    const mediaRow = database.db
      .prepare("SELECT poster_path, poster_source_json FROM media_items WHERE canonical_key = 'movie:cachetest'")
      .get() as { poster_path: string | null; poster_source_json: string | null };
    assert.equal(mediaRow.poster_path, null);
    assert.equal(mediaRow.poster_source_json, '{"serverId":1}');

    // Update TTL via admin settings API
    const patchRes = await admin.request('/api/auth/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ imageCacheTtlDays: 14 }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.imageCacheTtlDays, 14);

    // Clear remaining cache via DELETE /api/auth/admin/image-cache
    const clearRes = await admin.request('/api/auth/admin/image-cache', { method: 'DELETE' });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.json.deletedCount, 1);
    assert.equal(clearRes.json.stats.fileCount, 0);
    assert.equal(clearRes.json.stats.totalBytes, 0);
    assert.equal(fs.existsSync(freshPath), false);

    const statsAfter = await getImageCacheStats(database, config);
    assert.equal(statsAfter.fileCount, 0);
    assert.equal(statsAfter.ttlDays, 14);
  } finally {
    srv.server.close();
    database.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('monthly watch records: /api/stats availableMonths & /api/stats/month aggregation, activeDays, ranges & tz boundary', async () => {
  const tempDir = createTempDir();
  const posterDir = path.join(tempDir, 'posters');
  fs.mkdirSync(posterDir, { recursive: true });

  const config: AppConfig = {
    port: 0,
    host: '127.0.0.1',
    dataDir: tempDir,
    dbPath: path.join(tempDir, 'monthly.db'),
    posterDir,
    publicUrl: 'https://watch.example.com',
    appSecret: 'unit-test-secret-value-at-least-32-chars',
    cookieSecure: 'auto',
    defaultSyncIntervalMinutes: 10,
    allowLocalAuthEnv: true,
    tmdbApiKeyEnv: '',
    envOidcDefaults: {},
  };

  const database = new AppDatabase(config.dbPath);
  const app = createApp(database, config);
  const srv = await startServer(app);

  try {
    const client = new CookieJarClient(srv.baseUrl);
    const reg = await client.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'password123' }),
    });
    assert.equal(reg.status, 201);
    const userId = reg.json.user.id;

    const insertMedia = database.db.prepare(`
      INSERT INTO media_items (canonical_key, series_canonical_key, media_type, title, series_title, season_number, episode_number, year, runtime_minutes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const ep1 = Number(
      insertMedia.run('ep:bb:s1e1', 'series:bb', 'episode', 'Pilot', '绝命毒师', 1, 1, 2008, 58).lastInsertRowid,
    );
    const ep2 = Number(
      insertMedia.run('ep:bb:s1e2', 'series:bb', 'episode', 'Cat', '绝命毒师', 1, 2, 2008, 48).lastInsertRowid,
    );
    const ep3 = Number(
      insertMedia.run('ep:bb:s1e3', 'series:bb', 'episode', 'Bag', '绝命毒师', 1, 3, 2008, 48).lastInsertRowid,
    );
    const epNov = Number(
      insertMedia.run('ep:bb:s2e1', 'series:bb', 'episode', 'Seven', '绝命毒师', 2, 1, 2009, 47).lastInsertRowid,
    );
    const mov1 = Number(
      insertMedia.run('movie:inception', null, 'movie', '盗梦空间', null, null, null, 2010, 148).lastInsertRowid,
    );

    const insertWatch = database.db.prepare(`
      INSERT INTO watch_events (user_id, media_item_id, server_name, library_name, watched_at, date_known, runtime_minutes, source, deleted_at)
      VALUES (?, ?, 'NAS', '媒体库', ?, ?, ?, 'emby_poll', ?)
    `);

    // 2026-12 in UTC+8 (tzOffset=480):
    // 2026-11-30T17:30:00.000Z => 2026-12-01 01:30 +08:00 (Dec day 1)
    insertWatch.run(userId, ep1, '2026-11-30T17:30:00.000Z', 1, 58, null);
    // Same local day (Dec day 1): 2026-12-01 14:00 +08:00
    insertWatch.run(userId, ep2, '2026-12-01T06:00:00.000Z', 1, 48, null);
    // Second local day (Dec day 5): 2026-12-05 21:00 +08:00
    insertWatch.run(userId, ep3, '2026-12-05T13:00:00.000Z', 1, 48, null);
    // Movie on Dec day 5 (same active day as ep3 -> month activeDays should be 2!)
    insertWatch.run(userId, mov1, '2026-12-05T15:00:00.000Z', 1, 148, null);
    // Soft-deleted & date_known=0 records must be excluded
    insertWatch.run(userId, ep3, '2026-12-06T12:00:00.000Z', 1, 48, '2026-12-06T13:00:00.000Z');
    insertWatch.run(userId, ep3, '2026-12-07T12:00:00.000Z', 0, 48, null);

    // 2026-11 in UTC+8:
    insertWatch.run(userId, epNov, '2026-11-15T12:00:00.000Z', 1, 47, null);

    // 1. /api/stats exposes availableMonths descending
    const stats = await client.request('/api/stats?year=all&tzOffset=480');
    assert.equal(stats.status, 200);
    assert.deepEqual(stats.json.availableMonths, ['2026-12', '2026-11']);

    // 2. /api/stats/month for 2026-12
    const dec = await client.request('/api/stats/month?month=2026-12&tzOffset=480');
    assert.equal(dec.status, 200);
    assert.equal(dec.json.month, '2026-12');
    assert.equal(dec.json.summary.activeDays, 2);
    assert.equal(dec.json.summary.showCount, 1);
    assert.equal(dec.json.summary.episodeCount, 3);
    assert.equal(dec.json.summary.uniqueMovies, 1);
    assert.equal(dec.json.summary.movieCount, 1);
    assert.equal(dec.json.summary.totalMinutes, 58 + 48 + 48 + 148);

    assert.equal(dec.json.shows.length, 1);
    assert.equal(dec.json.shows[0].seriesTitle, '绝命毒师');
    assert.equal(dec.json.shows[0].episodes, 3);
    assert.equal(dec.json.shows[0].activeDays, 2);
    assert.equal(dec.json.shows[0].minutes, 154);
    assert.equal(dec.json.shows[0].episodeRange, 'S01E01–E03');
    assert.equal(dec.json.shows[0].lastWatchedDate, '2026-12-05');

    assert.equal(dec.json.movies.length, 1);
    assert.equal(dec.json.movies[0].title, '盗梦空间');
    assert.equal(dec.json.movies[0].activeDays, 1);
    assert.equal(dec.json.movies[0].watches, 1);
    assert.equal(dec.json.movies[0].year, 2010);

    // 3. /api/stats/month for 2026-11 does NOT include 2026-11-30T17:30Z (which is Dec 1 in UTC+8)
    const nov = await client.request('/api/stats/month?month=2026-11&tzOffset=480');
    assert.equal(nov.status, 200);
    assert.equal(nov.json.summary.activeDays, 1);
    assert.equal(nov.json.shows.length, 1);
    assert.equal(nov.json.shows[0].episodes, 1);
    assert.equal(nov.json.shows[0].episodeRange, 'S02E01');
    assert.equal(nov.json.movies.length, 0);

    // 4. Invalid month rejected with 400
    const bad = await client.request('/api/stats/month?month=2026-13&tzOffset=480');
    assert.equal(bad.status, 400);
  } finally {
    srv.server.close();
    database.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
