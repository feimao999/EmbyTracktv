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

test('end-to-end multi-Emby sync, cross-server merge, library visibility toggle, rewatch & delete', async () => {
  const tempDir = createTempDir();
  const posterDir = path.join(tempDir, 'posters');
  fs.mkdirSync(posterDir, { recursive: true });

  // Dynamic mock state for Emby #1 (Local NAS)
  let emby1MoviePlayCount = 1;
  let emby1MovieLastPlayed = '2026-12-10T13:00:00.000Z';

  const mockEmby1 = await startServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');

    if (url.pathname === '/emby/Users/AuthenticateByName' && req.method === 'POST') {
      res.end(JSON.stringify({ AccessToken: 'tok-emby-1', User: { Id: 'u1', Name: 'Richard' } }));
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
                  LastPlayedDate: '2026-12-11T15:00:00.000Z',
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
        // Emby #1 still thinks S01E02 is NextUp, even though user watched S01E02 on Emby #2!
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
    res.setHeader('Content-Type', 'application/json');

    if (url.pathname === '/emby/Users') {
      res.end(
        JSON.stringify([
          { Id: 'u2-a', Name: 'RichardRemote' },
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
                ProviderIds: { Tmdb: '1396' }, // Same TMDB ID as Emby #1!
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
                LastPlayedDate: '2026-12-12T06:00:00.000Z',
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
    publicUrl: 'http://127.0.0.1',
    appSecret: 'unit-test-secret-value-at-least-32-chars',
    cookieSecure: false,
    defaultSyncIntervalMinutes: 5,
    allowLocalAuthEnv: true,
    allowLocalRegisterEnv: true,
    tmdbApiKeyEnv: '',
    oidcProviders: [],
  };

  const database = new AppDatabase(config.dbPath);
  const app = createApp(database, config);
  const { server: appServer, baseUrl } = await startServer(app);

  try {
    const user1 = new CookieJarClient(baseUrl);
    const user2 = new CookieJarClient(baseUrl);

    // 1. Register user1 (becomes admin) & user2 (normal user)
    const reg1 = await user1.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'richard', password: 'password123', displayName: 'Richard' }),
    });
    assert.equal(reg1.status, 201);
    assert.equal(reg1.json.user.isAdmin, true);

    const reg2 = await user2.request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice', password: 'password123', displayName: 'Alice' }),
    });
    assert.equal(reg2.status, 201);
    assert.equal(reg2.json.user.isAdmin, false);

    // Safety check: admin cannot disable local auth if no OIDC configured
    const disableLocalFail = await user1.request('/api/auth/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ localAuthEnabled: false }),
    });
    assert.equal(disableLocalFail.status, 400);

    // 2. Add Emby #1 via username/password token mode
    const add1 = await user1.request('/api/servers', {
      method: 'POST',
      body: JSON.stringify({
        authMode: 'user_token',
        baseUrl: mockEmby1.baseUrl,
        name: '家里NAS',
        username: 'Richard',
        password: 'emby-password',
        importHistory: true,
      }),
    });
    assert.equal(add1.status, 201);
    assert.equal(add1.json.server.libraries.length, 3);
    const srv1Id = add1.json.server.id;

    // Probe Emby #2 via API Key -> returns users list, then add specifically for u2-a ONLY
    const probe2 = await user1.request('/api/servers/probe-api-key', {
      method: 'POST',
      body: JSON.stringify({ baseUrl: mockEmby2.baseUrl, apiKey: 'admin-key-2' }),
    });
    assert.equal(probe2.status, 200);
    assert.equal(probe2.json.users.length, 2);

    const add2 = await user1.request('/api/servers', {
      method: 'POST',
      body: JSON.stringify({
        authMode: 'api_key',
        baseUrl: mockEmby2.baseUrl,
        name: '二号服',
        apiKey: 'admin-key-2',
        embyUserId: 'u2-a',
        embyUsername: 'RichardRemote',
        importHistory: true,
      }),
    });
    assert.equal(add2.status, 201);
    const srv2Id = add2.json.server.id;

    // Wait briefly for async initial sync or trigger explicit sync-all
    await user1.request(`/api/servers/${srv1Id}/sync`, { method: 'POST' });
    await user1.request(`/api/servers/${srv2Id}/sync`, { method: 'POST' });

    // 3. Verify unified dashboard across both Emby servers!
    // Total: Inception (148m) + BB S01E01 (58m) + Frieren S01E01 (24m) + BB S01E02 (48m) = 278m, 4 watches, 2 unique shows
    const dash1 = await user1.request('/api/dashboard?tzOffset=480');
    assert.equal(dash1.status, 200);
    assert.equal(dash1.json.summary.totalWatches, 4);
    assert.equal(dash1.json.summary.movieCount, 1);
    assert.equal(dash1.json.summary.episodeCount, 3);
    assert.equal(dash1.json.summary.uniqueShowsCount, 2); // Breaking Bad merged across Emby #1 & #2!
    assert.equal(dash1.json.summary.totalMinutes, 148 + 58 + 24 + 48);

    // Up Next should skip S01E02 (already watched on Emby #2) and show S01E03!
    assert.equal(dash1.json.upNext.length, 1);
    assert.equal(dash1.json.upNext[0].episodeNumber, 3);

    // Verify User 2 isolation (cannot see User 1's data)
    const dashUser2 = await user2.request('/api/dashboard?tzOffset=480');
    assert.equal(dashUser2.json.summary.totalWatches, 0);

    // 4. Test non-destructive Library Visibility Toggle (hide 动漫库 lib3 -> immediately hidden, re-enable -> restored!)
    const animeLib = dash1.json.libraries.find((l: any) => l.name === '动漫库');
    assert(animeLib);

    const hideRes = await user1.request(`/api/servers/${srv1Id}/libraries/${animeLib.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isVisible: false }),
    });
    assert.equal(hideRes.status, 200);

    const dashHidden = await user1.request('/api/dashboard?tzOffset=480');
    assert.equal(dashHidden.json.summary.totalWatches, 3);
    assert.equal(dashHidden.json.summary.uniqueShowsCount, 1);
    assert.equal(dashHidden.json.summary.totalMinutes, 148 + 58 + 48);

    // Show 动漫库 again -> Frieren immediately reappears!
    await user1.request(`/api/servers/${srv1Id}/libraries/${animeLib.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isVisible: true }),
    });
    const dashRestored = await user1.request('/api/dashboard?tzOffset=480');
    assert.equal(dashRestored.json.summary.totalWatches, 4);

    // 5. Test Rewatch detection (Emby #1 movie PlayCount 1 -> 2 with newer date)
    emby1MoviePlayCount = 2;
    emby1MovieLastPlayed = '2026-12-12T08:30:00.000Z';
    const resync = await user1.request(`/api/servers/${srv1Id}/sync`, { method: 'POST' });
    assert.equal(resync.json.result.eventsAdded, 1);

    const histAfterRewatch = await user1.request('/api/history?tzOffset=480');
    assert.equal(histAfterRewatch.json.total, 5);
    const rewatchEvent = histAfterRewatch.json.items.find((i: any) => i.source === 'emby_rewatch');
    assert(rewatchEvent);

    // 6. Delete an event -> subsequent sync must NOT re-import it!
    const delRes = await user1.request(`/api/history/${rewatchEvent.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    await user1.request(`/api/servers/${srv1Id}/sync`, { method: 'POST' });
    const histAfterDel = await user1.request('/api/history?tzOffset=480');
    assert.equal(histAfterDel.json.total, 4);

    // 7. Verify Stats merge & CSV/JSON Export
    const stats = await user1.request('/api/stats?year=2026&tzOffset=480');
    assert.equal(stats.status, 200);
    assert.equal(stats.json.topShows[0].episodes, 2); // Breaking Bad merged S01E01 + S01E02!
    assert.equal(stats.json.servers.length, 2);

    const exportJson = await user1.request('/api/export?format=json');
    assert.equal(exportJson.status, 200);
    assert.equal(exportJson.json.count, 4);

    const exportCsv = await user1.request('/api/export?format=csv');
    assert.equal(exportCsv.status, 200);
    assert.match(exportCsv.text, /盗梦空间/);
  } finally {
    appServer.close();
    mockEmby1.server.close();
    mockEmby2.server.close();
    database.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
