import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AppDatabase } from '../server/db.js';
import { AppConfig } from '../server/config.js';
import { createApp } from '../server/index.js';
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

test('end-to-end v1.1: single local admin, dynamic OIDC settings, multi-Emby merge, Up Next recency sort, day calendar & library toggle', async () => {
  const tempDir = createTempDir();
  const posterDir = path.join(tempDir, 'posters');
  fs.mkdirSync(posterDir, { recursive: true });

  // Dynamic mock state for Emby #1 (Local NAS)
  let emby1MoviePlayCount = 1;
  let emby1MovieLastPlayed = '2026-12-10T13:00:00.000Z';

  const mockEmby1 = await startServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (url.pathname.includes('/Images/')) {
      // Return minimal fake JPEG bytes for poster/still caching test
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
                  Id: 'ser-anime-1',
                  Name: '葬送的芙莉莲',
                  Type: 'Series',
                  ProductionYear: 2023,
                  Genres: ['动画', '奇幻'],
                  ProviderIds: { Tmdb: '209867' },
                },
              ],
              TotalRecordCount: 1,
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
                Id: 'ep-anime-1',
                Name: '冒险的终点',
                Type: 'Episode',
                SeriesId: 'ser-anime-1',
                SeriesName: '葬送的芙莉莲',
                ParentIndexNumber: 1,
                IndexNumber: 1,
                RunTimeTicks: 24 * 60 * 10_000_000,
                UserData: {
                  Played: true,
                  PlayCount: 1,
                  LastPlayedDate: '2026-12-11T05:00:00.000Z', // Older than Breaking Bad S01E02 (Dec 12)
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
      const parentId = url.searchParams.get('ParentId');
      if (parentId === 'lib2') {
        res.end(
          JSON.stringify({
            Items: [
              {
                Id: 'ep-bb-2-on-emby1',
                Name: '袋中猫',
                Type: 'Episode',
                SeriesId: 'ser-bb-1',
                SeriesName: '绝命毒师',
                ParentIndexNumber: 1,
                IndexNumber: 2,
                RunTimeTicks: 48 * 60 * 10_000_000,
              },
            ],
          }),
        );
        return;
      }
      if (parentId === 'lib3') {
        // Older show NextUp (even with an older stale LastPlayedDate on this unwatched episode!)
        res.end(
          JSON.stringify({
            Items: [
              {
                Id: 'ep-anime-2',
                Name: '不需要魔法',
                Type: 'Episode',
                SeriesId: 'ser-anime-1',
                SeriesName: '葬送的芙莉莲',
                ParentIndexNumber: 1,
                IndexNumber: 2,
                RunTimeTicks: 24 * 60 * 10_000_000,
                UserData: { LastPlayedDate: '2026-12-01T01:00:00.000Z' },
              },
            ],
          }),
        );
        return;
      }
      res.end(JSON.stringify({ Items: [] }));
      return;
    }
    if (url.pathname === '/emby/Users/u1/Items/Resume') {
      res.end(JSON.stringify({ Items: [] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  // Mock Emby #2 (Remote Emby using API Key + specific user)
  const mockEmby2 = await startServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (url.pathname.includes('/Images/')) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return;
    }

    res.setHeader('Content-Type', 'application/json');

    if (url.pathname === '/emby/Users') {
      res.end(
        JSON.stringify([
          { Id: 'u2-a', Name: 'RemoteMe' },
          { Id: 'u2-b', Name: 'OtherPerson' },
        ]),
      );
      return;
    }
    if (url.pathname === '/emby/System/Info/Public') {
      res.end(JSON.stringify({ ServerName: 'RemoteEmby' }));
      return;
    }
    if (url.pathname === '/emby/Users/u2-a/Views') {
      res.end(JSON.stringify({ Items: [{ Id: 'rlib1', Name: '远程剧集', CollectionType: 'tvshows' }] }));
      return;
    }
    if (url.pathname === '/emby/Users/u2-a/Items') {
      const types = url.searchParams.get('IncludeItemTypes');
      if (types === 'Series') {
        res.end(
          JSON.stringify({
            Items: [
              {
                Id: 'ser-bb-remote',
                Name: 'Breaking Bad',
                Type: 'Series',
                ProductionYear: 2008,
                Genres: ['剧情'],
                ProviderIds: { Tmdb: '1396' },
              },
            ],
            TotalRecordCount: 1,
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          Items: [
            {
              Id: 'ep-bb-2-remote',
              Name: 'Cat in the Bag',
              Type: 'Episode',
              SeriesId: 'ser-bb-remote',
              SeriesName: 'Breaking Bad',
              ParentIndexNumber: 1,
              IndexNumber: 2,
              RunTimeTicks: 48 * 60 * 10_000_000,
              UserData: {
                Played: true,
                PlayCount: 1,
                LastPlayedDate: '2026-12-12T06:00:00.000Z', // Most recent watch!
              },
            },
          ],
          TotalRecordCount: 1,
        }),
      );
      return;
    }
    if (url.pathname === '/emby/Shows/NextUp') {
      res.end(
        JSON.stringify({
          Items: [
            {
              Id: 'ep-bb-3-remote',
              Name: '...And the Bag is in the River',
              Type: 'Episode',
              SeriesId: 'ser-bb-remote',
              SeriesName: 'Breaking Bad',
              ParentIndexNumber: 1,
              IndexNumber: 3,
              RunTimeTicks: 48 * 60 * 10_000_000,
              // Note: unwatched NextUp has NO LastPlayedDate! Should STILL sort #1 based on S01E02 watch date!
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname === '/emby/Users/u2-a/Items/Resume') {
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
    cookieSecure: false,
    defaultSyncIntervalMinutes: 5,
    allowLocalAuthEnv: true,
    tmdbApiKeyEnv: '',
    envOidcDefaults: {},
  };

  const database = new AppDatabase(config.dbPath);
  const app = createApp(database, config);
  const { server: appServer, baseUrl } = await startServer(app);

  try {
    const admin = new CookieJarClient(baseUrl);
    const intruder = new CookieJarClient(baseUrl);

    // 1. First registration creates the single local admin
    const reg1 = await admin.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'password123', displayName: '管理员' }),
    });
    assert.equal(reg1.status, 201);
    assert.equal(reg1.json.user.isAdmin, true);

    // Second local registration MUST be blocked (local registration disabled after initial admin!)
    const reg2 = await intruder.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'randomuser', password: 'password123' }),
    });
    assert.equal(reg2.status, 403);

    // 2. Admin configures Authentik & Google OIDC dynamically in Web UI
    const saveOidc = await admin.request('/api/auth/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        authentik: {
          name: 'Authentik',
          issuer: 'https://auth.example.com/application/o/embytracktv',
          clientId: 'authk-id',
          clientSecret: 'authk-secret',
          enabled: true,
          allowRegister: true,
        },
        google: {
          clientId: 'google-id',
          clientSecret: 'google-secret',
          enabled: true,
          allowRegister: false,
        },
      }),
    });
    assert.equal(saveOidc.status, 200);
    assert.equal(saveOidc.json.authentik.enabled, true);
    assert.equal(saveOidc.json.authentik.hasClientSecret, true);
    assert.equal(saveOidc.json.google.allowRegister, false);

    // Providers endpoint immediately reflects enabled Authentik & Google!
    const provRes = await intruder.request('/api/auth/providers');
    assert.equal(provRes.json.canRegisterAdmin, false);
    assert.equal(provRes.json.oidcProviders.length, 2);

    // Cannot disable local auth until at least one OIDC user is promoted to admin
    const disableFail = await admin.request('/api/auth/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ localAuthEnabled: false }),
    });
    assert.equal(disableFail.status, 400);

    // Simulate an OIDC user joining as normal user, then Admin promotes them to Admin
    database.db
      .prepare(`
        INSERT INTO users (username, display_name, auth_provider, provider_subject, is_admin, sync_interval_minutes)
        VALUES ('feimao', 'Feimao', 'authentik', 'sub-123', 0, 5)
      `)
      .run();
    const usersList = await admin.request('/api/auth/admin/users');
    assert.equal(usersList.json.users.length, 2);
    const oidcUser = usersList.json.users.find((u: any) => u.authProvider === 'authentik');
    assert.equal(oidcUser.isAdmin, false);

    const promote = await admin.request(`/api/auth/admin/users/${oidcUser.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isAdmin: true }),
    });
    assert.equal(promote.status, 200);
    assert.equal(promote.json.user.isAdmin, true);

    // Now disabling local auth succeeds cleanly!
    const disableOk = await admin.request('/api/auth/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ localAuthEnabled: false }),
    });
    assert.equal(disableOk.status, 200);
    assert.equal(disableOk.json.localAuthEnabled, false);

    // 3. Add Emby #1 (user/pass) and Emby #2 (API Key single-user)
    const add1 = await admin.request('/api/servers', {
      method: 'POST',
      body: JSON.stringify({
        authMode: 'user_token',
        baseUrl: mockEmby1.baseUrl,
        name: '家里NAS',
        username: 'AdminEmby',
        password: 'emby-password',
        importHistory: true,
      }),
    });
    assert.equal(add1.status, 201);
    const srv1Id = add1.json.server.id;

    const add2 = await admin.request('/api/servers', {
      method: 'POST',
      body: JSON.stringify({
        authMode: 'api_key',
        baseUrl: mockEmby2.baseUrl,
        name: '二号服',
        apiKey: 'admin-key-2',
        embyUserId: 'u2-a',
        embyUsername: 'RemoteMe',
        importHistory: true,
      }),
    });
    assert.equal(add2.status, 201);
    const srv2Id = add2.json.server.id;

    await admin.request(`/api/servers/${srv1Id}/sync`, { method: 'POST' });
    await admin.request(`/api/servers/${srv2Id}/sync`, { method: 'POST' });

    // 4. Verify Dashboard, cross-server merge, AND Up Next recency sort!
    const dash = await admin.request('/api/dashboard?tzOffset=480');
    assert.equal(dash.status, 200);
    assert.equal(dash.json.summary.totalWatches, 4);
    assert.equal(dash.json.summary.uniqueShowsCount, 2);
    assert.equal(dash.json.summary.totalMinutes, 148 + 58 + 24 + 48);

    // CRITICAL: Breaking Bad (last watched Dec 12) MUST be #1 before Frieren (last watched Dec 11)!
    assert.equal(dash.json.upNext.length, 2);
    assert.equal(dash.json.upNext[0].episodeNumber, 3); // Breaking Bad S01E03 first!
    assert.equal(dash.json.upNext[1].seriesTitle, '葬送的芙莉莲'); // Frieren S01E02 second!

    // 5. Verify History calendarCounts, single-day filter & 16:9 backdropUrl
    const histAll = await admin.request('/api/history?tzOffset=480');
    assert.equal(histAll.status, 200);
    assert.equal(histAll.json.total, 4);
    assert(histAll.json.calendarCounts.length >= 3);
    assert(histAll.json.items[0].backdropUrl); // Emby 16:9 still cached!

    const histDec12 = await admin.request('/api/history?tzOffset=480&date=2026-12-12');
    assert.equal(histDec12.status, 200);
    assert.equal(histDec12.json.total, 1);
    assert.equal(histDec12.json.items[0].episodeNumber, 2);

    // 6. Test Library Visibility Toggle (hide 动漫库 -> immediately hidden, re-enable -> restored)
    const animeLib = dash.json.libraries.find((l: any) => l.name === '动漫库');
    assert(animeLib);
    await admin.request(`/api/servers/${srv1Id}/libraries/${animeLib.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isVisible: false }),
    });
    const dashHidden = await admin.request('/api/dashboard?tzOffset=480');
    assert.equal(dashHidden.json.summary.totalWatches, 3);
    assert.equal(dashHidden.json.upNext.length, 1);

    await admin.request(`/api/servers/${srv1Id}/libraries/${animeLib.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isVisible: true }),
    });
    const dashRestored = await admin.request('/api/dashboard?tzOffset=480');
    assert.equal(dashRestored.json.summary.totalWatches, 4);

    // 7. Rewatch + soft-delete protection
    emby1MoviePlayCount = 2;
    emby1MovieLastPlayed = '2026-12-12T08:30:00.000Z';
    const resync = await admin.request(`/api/servers/${srv1Id}/sync`, { method: 'POST' });
    assert.equal(resync.json.result.eventsAdded, 1);

    const histAfterRewatch = await admin.request('/api/history?tzOffset=480');
    const rewatchEvent = histAfterRewatch.json.items.find((i: any) => i.source === 'emby_rewatch');
    assert(rewatchEvent);

    await admin.request(`/api/history/${rewatchEvent.id}`, { method: 'DELETE' });
    await admin.request(`/api/servers/${srv1Id}/sync`, { method: 'POST' });
    const histAfterDel = await admin.request('/api/history?tzOffset=480');
    assert.equal(histAfterDel.json.total, 4);
  } finally {
    appServer.close();
    mockEmby1.server.close();
    mockEmby2.server.close();
    database.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
