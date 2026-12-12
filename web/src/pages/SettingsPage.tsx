import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  LogOut,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Sliders,
  Trash2,
  Users,
} from 'lucide-react';
import {
  AdminSettings,
  api,
  EmbyServerInfo,
  formatDateTime,
  LibraryInfo,
  UserProfile,
} from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';

interface SettingsPageProps {
  user: UserProfile;
  version: string;
  repoUrl: string;
  adminSettings?: AdminSettings;
  onUserUpdated: (user: UserProfile) => void;
  onAdminUpdated: (s: AdminSettings) => void;
  onSyncStarted: () => void;
  onDataChanged: () => void;
  onLogout: () => void;
}

type ThemeChoice = 'system' | 'light' | 'dark';
type InlineMsg = { type: 'info' | 'error'; text: string } | null;

function readThemeChoice(): ThemeChoice {
  try {
    const val = localStorage.getItem('color-scheme');
    if (val === 'light' || val === 'dark') return val;
  } catch {
    // ignore
  }
  return 'system';
}

function applyThemeChoice(choice: ThemeChoice): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (choice === 'system') {
    if (meta) meta.content = 'light dark';
    try {
      localStorage.removeItem('color-scheme');
    } catch {
      // ignore
    }
  } else {
    if (meta) meta.content = choice;
    try {
      localStorage.setItem('color-scheme', choice);
    } catch {
      // ignore
    }
  }
}

function buildEmbyUrl(protocol: 'http://' | 'https://', rawHost: string): string {
  const trimmed = rawHost.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${protocol}${trimmed}`;
}

function InlineFeedback({ msg }: { msg: InlineMsg }) {
  if (!msg) return null;
  return (
    <span className={`inline-feedback ${msg.type}`} role="status" aria-live="polite">
      {msg.text}
    </span>
  );
}

export function SettingsPage({
  user,
  version,
  repoUrl,
  adminSettings,
  onUserUpdated,
  onAdminUpdated,
  onSyncStarted,
  onDataChanged,
  onLogout,
}: SettingsPageProps) {
  const [servers, setServers] = useState<EmbyServerInfo[]>([]);
  const [loadingServers, setLoadingServers] = useState(true);

  // Scoped inline feedback messages right next to their respective actions
  const [serversMsg, setServersMsg] = useState<InlineMsg>(null);
  const [addServerMsg, setAddServerMsg] = useState<InlineMsg>(null);
  const [prefsMsg, setPrefsMsg] = useState<InlineMsg>(null);
  const [oidcMsg, setOidcMsg] = useState<InlineMsg>(null);
  const [policyMsg, setPolicyMsg] = useState<InlineMsg>(null);
  const [usersMsg, setUsersMsg] = useState<InlineMsg>(null);

  // Add Emby form
  const [authMode, setAuthMode] = useState<'user_token' | 'api_key'>('user_token');
  const [protocol, setProtocol] = useState<'http://' | 'https://'>('http://');
  const [hostInput, setHostInput] = useState('');
  const [serverAlias, setServerAlias] = useState('');
  const [embyUsername, setEmbyUsername] = useState('');
  const [embyPassword, setEmbyPassword] = useState('');
  const [showEmbyPass, setShowEmbyPass] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [probedUsers, setProbedUsers] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedEmbyUserId, setSelectedEmbyUserId] = useState('');
  const [probing, setProbing] = useState(false);
  const [importHistory, setImportHistory] = useState(true);
  const [addingServer, setAddingServer] = useState(false);

  // Delete server confirm
  const [deleteTarget, setDeleteTarget] = useState<EmbyServerInfo | null>(null);
  const [keepHistoryOnDelete, setKeepHistoryOnDelete] = useState(true);

  // Personal preferences
  const [displayName, setDisplayName] = useState(user.displayName);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [theme, setTheme] = useState<ThemeChoice>(readThemeChoice);

  // Admin state
  const [adminUsers, setAdminUsers] = useState<UserProfile[]>([]);
  const [savingOidc, setSavingOidc] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [globalSyncInterval, setGlobalSyncInterval] = useState(
    String(adminSettings?.syncIntervalMinutes ?? 60),
  );

  const [authkEnabled, setAuthkEnabled] = useState(adminSettings?.authentik.enabled ?? false);
  const [authkAllowReg, setAuthkAllowReg] = useState(adminSettings?.authentik.allowRegister ?? true);
  const [authkName, setAuthkName] = useState(adminSettings?.authentik.name ?? 'Authentik');
  const [authkIssuer, setAuthkIssuer] = useState(adminSettings?.authentik.issuer ?? '');
  const [authkClientId, setAuthkClientId] = useState(adminSettings?.authentik.clientId ?? '');
  const [authkSecret, setAuthkSecret] = useState('');
  const [authkScopes, setAuthkScopes] = useState(adminSettings?.authentik.scopes ?? 'openid profile email');

  const [googleEnabled, setGoogleEnabled] = useState(adminSettings?.google.enabled ?? false);
  const [googleAllowReg, setGoogleAllowReg] = useState(adminSettings?.google.allowRegister ?? false);
  const [googleClientId, setGoogleClientId] = useState(adminSettings?.google.clientId ?? '');
  const [googleSecret, setGoogleSecret] = useState('');

  useEffect(() => {
    if (!adminSettings) return;
    setGlobalSyncInterval(String(adminSettings.syncIntervalMinutes ?? 60));
    setAuthkEnabled(adminSettings.authentik.enabled);
    setAuthkAllowReg(adminSettings.authentik.allowRegister);
    setAuthkName(adminSettings.authentik.name);
    setAuthkIssuer(adminSettings.authentik.issuer);
    setAuthkClientId(adminSettings.authentik.clientId);
    setAuthkScopes(adminSettings.authentik.scopes);
    setGoogleEnabled(adminSettings.google.enabled);
    setGoogleAllowReg(adminSettings.google.allowRegister);
    setGoogleClientId(adminSettings.google.clientId);
  }, [adminSettings]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme') {
        const next = readThemeChoice();
        setTheme(next);
        applyThemeChoice(next);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const loadServers = useCallback(async () => {
    setLoadingServers(true);
    try {
      const res = await api.getServers();
      setServers(res.servers);
    } finally {
      setLoadingServers(false);
    }
  }, []);

  const loadAdminUsers = useCallback(async () => {
    if (!user.isAdmin) return;
    const res = await api.getAdminUsers().catch(() => null);
    if (res) setAdminUsers(res.users);
  }, [user.isAdmin]);

  useEffect(() => {
    void loadServers();
    void loadAdminUsers();
  }, [loadServers, loadAdminUsers]);

  const handleHostChange = (val: string) => {
    if (val.toLowerCase().startsWith('https://')) {
      setProtocol('https://');
      setHostInput(val.slice(8));
    } else if (val.toLowerCase().startsWith('http://')) {
      setProtocol('http://');
      setHostInput(val.slice(7));
    } else {
      setHostInput(val);
    }
  };

  const handleProbeApiKey = async () => {
    setAddServerMsg(null);
    setProbing(true);
    try {
      const fullUrl = buildEmbyUrl(protocol, hostInput);
      const res = await api.probeApiKey(fullUrl, apiKey);
      setProbedUsers(res.users);
      if (res.users.length > 0) setSelectedEmbyUserId(res.users[0].id);
      if (!serverAlias && res.serverName) setServerAlias(res.serverName);
      setAddServerMsg({
        type: 'info',
        text: `连接成功，发现 ${res.users.length} 个 Emby 用户，请选择仅同步哪一个用户。`,
      });
    } catch (err) {
      setAddServerMsg({ type: 'error', text: err instanceof Error ? err.message : '验证失败' });
    } finally {
      setProbing(false);
    }
  };

  const handleAddServer = async (e: FormEvent) => {
    e.preventDefault();
    setAddServerMsg(null);
    setAddingServer(true);
    try {
      const fullUrl = buildEmbyUrl(protocol, hostInput);
      const chosenUser = probedUsers.find((u) => u.id === selectedEmbyUserId);
      await api.addServer(
        authMode === 'api_key'
          ? {
              authMode: 'api_key',
              baseUrl: fullUrl,
              name: serverAlias || undefined,
              apiKey,
              embyUserId: selectedEmbyUserId,
              embyUsername: chosenUser?.name || '',
              importHistory,
            }
          : {
              authMode: 'user_token',
              baseUrl: fullUrl,
              name: serverAlias || undefined,
              username: embyUsername,
              password: embyPassword,
              importHistory,
            },
      );
      setHostInput('');
      setServerAlias('');
      setEmbyUsername('');
      setEmbyPassword('');
      setApiKey('');
      setProbedUsers([]);
      setSelectedEmbyUserId('');
      setAddServerMsg({
        type: 'info',
        text: '添加成功，已在后台开始首次同步（页面可正常浏览）！',
      });
      await loadServers();
      onSyncStarted();
    } catch (err) {
      setAddServerMsg({ type: 'error', text: err instanceof Error ? err.message : '添加失败' });
    } finally {
      setAddingServer(false);
    }
  };

  const handleSyncServer = async (id: number, full = false) => {
    setServersMsg(null);
    try {
      await api.syncServer(id, full);
      setServersMsg({
        type: 'info',
        text: full ? '已触发后台全量同步，完成后页面将自动刷新。' : '已触发后台增量同步，完成后页面将自动刷新。',
      });
      onSyncStarted();
    } catch (err) {
      setServersMsg({ type: 'error', text: err instanceof Error ? err.message : '同步触发失败' });
    }
  };

  const handleToggleLibrary = async (
    serverId: number,
    lib: LibraryInfo,
    patch: { syncEnabled?: boolean; isVisible?: boolean },
  ) => {
    await api.updateLibrary(serverId, lib.id, patch);
    await loadServers();
    onDataChanged();
  };

  const handleDeleteServer = async () => {
    if (!deleteTarget) return;
    await api.deleteServer(deleteTarget.id, keepHistoryOnDelete);
    setDeleteTarget(null);
    setServersMsg({ type: 'info', text: '服务器已移除。' });
    await loadServers();
    onDataChanged();
  };

  const handleSavePrefs = async (e: FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    setPrefsMsg(null);
    try {
      const res = await api.updatePreferences({ displayName });
      onUserUpdated(res.user);
      setPrefsMsg({ type: 'info', text: '个人设置已保存。' });
    } catch (err) {
      setPrefsMsg({ type: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleSaveOidc = async (e: FormEvent) => {
    e.preventDefault();
    setSavingOidc(true);
    setOidcMsg(null);
    try {
      const updated = await api.updateAdminSettings({
        authentik: {
          name: authkName,
          issuer: authkIssuer,
          clientId: authkClientId,
          clientSecret: authkSecret.trim() || undefined,
          scopes: authkScopes,
          enabled: authkEnabled,
          allowRegister: authkAllowReg,
        },
        google: {
          clientId: googleClientId,
          clientSecret: googleSecret.trim() || undefined,
          enabled: googleEnabled,
          allowRegister: googleAllowReg,
        },
      });
      setAuthkSecret('');
      setGoogleSecret('');
      onAdminUpdated(updated);
      setOidcMsg({ type: 'info', text: 'Authentik / Google 登录配置已保存并立即生效！' });
    } catch (err) {
      setOidcMsg({ type: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSavingOidc(false);
    }
  };

  const handleSaveGlobalSync = async (e: FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    setPolicyMsg(null);
    try {
      const mins = Number(globalSyncInterval);
      if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
        setPolicyMsg({ type: 'error', text: '请输入 1 ~ 1440 之间的分钟数' });
        return;
      }
      const updated = await api.updateAdminSettings({ syncIntervalMinutes: mins });
      onAdminUpdated(updated);
      setPolicyMsg({ type: 'info', text: `全站定时轮询间隔已设为每 ${updated.syncIntervalMinutes} 分钟一次。` });
    } catch (err) {
      setPolicyMsg({ type: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleToggleLocalAuth = async (enabled: boolean) => {
    setPolicyMsg(null);
    try {
      const updated = await api.updateAdminSettings({ localAuthEnabled: enabled });
      onAdminUpdated(updated);
      setPolicyMsg({ type: 'info', text: enabled ? '已开启本地管理员登录。' : '已关闭本地管理员登录。' });
    } catch (err) {
      setPolicyMsg({ type: 'error', text: err instanceof Error ? err.message : '切换失败' });
    }
  };

  const handleToggleUserAdmin = async (u: UserProfile) => {
    setUsersMsg(null);
    try {
      await api.updateAdminUser(u.id, !u.isAdmin);
      await loadAdminUsers();
      setUsersMsg({
        type: 'info',
        text: !u.isAdmin ? `已将「${u.displayName}」设为管理员。` : `已取消「${u.displayName}」的管理员权限。`,
      });
    } catch (err) {
      setUsersMsg({ type: 'error', text: err instanceof Error ? err.message : '操作失败' });
    }
  };

  return (
    <div className="form-stack" style={{ gap: '1.4rem' }}>
      <div className="section-header" style={{ marginBlockEnd: 0 }}>
        <h1 style={{ margin: 0, fontSize: '1.25rem' }}>设置与 Emby 服务器管理</h1>
        <button type="button" className="btn btn-sm" onClick={onLogout}>
          <LogOut size={15} /> 退出登录
        </button>
      </div>

      {/* Connected Emby servers */}
      <section className="form-stack">
        <div className="section-header" style={{ marginBlockEnd: 0 }}>
          <h2 className="section-title">
            <Server size={18} /> 已绑定的 Emby 服务器（支持多台汇聚）
          </h2>
          <InlineFeedback msg={serversMsg} />
        </div>

        {loadingServers ? (
          <div className="card muted">加载服务器列表...</div>
        ) : servers.length === 0 ? (
          <div className="card muted">尚未添加任何 Emby 服务器，请在下方添加你的第一台 Emby。</div>
        ) : (
          servers.map((srv) => (
            <article key={srv.id} className="server-card">
              <div className="server-card-head">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <strong>{srv.name}</strong>
                    <span className="tag">{srv.authMode === 'api_key' ? 'EMBY API KEY' : '账号密码'}</span>
                    {srv.embyUsername && <span className="tag tag-accent">Emby 用户：{srv.embyUsername}</span>}
                  </div>
                  <div className="muted" style={{ fontSize: '0.82rem', marginBlockStart: '0.25rem' }}>
                    {srv.baseUrl} · 上次同步：{formatDateTime(srv.lastSyncAt)}
                    {srv.lastSyncStatus === 'error' && (
                      <span style={{ color: 'var(--danger)' }}> · 失败：{srv.lastSyncError}</span>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleSyncServer(srv.id, false)}
                  >
                    <RefreshCw size={14} />
                    <span>增量同步</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={async () => {
                      setServersMsg(null);
                      try {
                        await api.refreshLibraries(srv.id);
                        await loadServers();
                        onDataChanged();
                        setServersMsg({ type: 'info', text: `已刷新「${srv.name}」的媒体库列表。` });
                      } catch (err) {
                        setServersMsg({
                          type: 'error',
                          text: err instanceof Error ? err.message : '刷新媒体库失败',
                        });
                      }
                    }}
                  >
                    刷新媒体库
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => {
                      setKeepHistoryOnDelete(true);
                      setDeleteTarget(srv);
                    }}
                  >
                    <Trash2 size={14} /> 移除
                  </button>
                </div>
              </div>

              {srv.libraries.length > 0 && (
                <div className="lib-table">
                  <div className="muted" style={{ fontSize: '0.8rem' }}>
                    媒体库控制：「后台同步」决定是否拉取该库；「在仪表盘显示」可随时隐藏或恢复（不删历史数据）。
                  </div>
                  {srv.libraries.map((lib) => (
                    <div key={lib.id} className="lib-row">
                      <div>
                        <strong style={{ fontSize: '0.9rem' }}>{lib.name}</strong>
                        <span className="muted" style={{ marginInlineStart: '0.45rem', fontSize: '0.78rem' }}>
                          ({lib.collectionType})
                        </span>
                      </div>
                      <div className="lib-toggles">
                        <label className="checkbox-row" style={{ fontSize: '0.84rem' }}>
                          <input
                            type="checkbox"
                            checked={lib.syncEnabled}
                            onChange={(e) =>
                              void handleToggleLibrary(srv.id, lib, { syncEnabled: e.target.checked })
                            }
                          />
                          <span>后台同步</span>
                        </label>
                        <label className="checkbox-row" style={{ fontSize: '0.84rem' }}>
                          <input
                            type="checkbox"
                            checked={lib.isVisible}
                            disabled={!lib.syncEnabled}
                            onChange={(e) =>
                              void handleToggleLibrary(srv.id, lib, { isVisible: e.target.checked })
                            }
                          />
                          <span>在仪表盘显示</span>
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </article>
          ))
        )}
      </section>

      {/* Add Emby server form */}
      <section className="card">
        <h2 className="section-title" style={{ marginBlockEnd: '0.9rem' }}>
          <Plus size={18} /> 添加 Emby 服务器
        </h2>
        <form onSubmit={handleAddServer} className="form-stack">
          <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, fontSize: '0.88rem', marginBlockEnd: '0.45rem' }}>
              认证方式
            </legend>
            <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
              <label className="checkbox-row">
                <input
                  type="radio"
                  name="embyAuthMode"
                  checked={authMode === 'user_token'}
                  onChange={() => setAuthMode('user_token')}
                />
                <span>账号密码</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="radio"
                  name="embyAuthMode"
                  checked={authMode === 'api_key'}
                  onChange={() => setAuthMode('api_key')}
                />
                <span>EMBY API KEY</span>
              </label>
            </div>
          </fieldset>

          <div className="stats-two-col">
            <div className="field">
              <label htmlFor="emby-url">Emby 服务器地址 *</label>
              <div className="protocol-input-row">
                <select
                  aria-label="协议类型"
                  className="select protocol-select"
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as 'http://' | 'https://')}
                >
                  <option value="http://">http://</option>
                  <option value="https://">https://</option>
                </select>
                <input
                  id="emby-url"
                  type="text"
                  className="input"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={hostInput}
                  onChange={(e) => handleHostChange(e.target.value)}
                  placeholder="192.168.1.10:8096 或 emby.example.com"
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="emby-alias">服务器备注名（可选）</label>
              <input
                id="emby-alias"
                type="text"
                className="input"
                value={serverAlias}
                onChange={(e) => setServerAlias(e.target.value)}
                placeholder="例如 家里 NAS / 二号服"
              />
            </div>
          </div>

          {authMode === 'user_token' ? (
            <div className="stats-two-col">
              <div className="field">
                <label htmlFor="emby-user">Emby 用户名 *</label>
                <input
                  id="emby-user"
                  type="text"
                  className="input"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={embyUsername}
                  onChange={(e) => setEmbyUsername(e.target.value)}
                  placeholder="你的 Emby 登录名"
                />
              </div>

              <div className="field">
                <label htmlFor="emby-pass">Emby 密码（若账号无密码可留空）</label>
                <div className="input-row">
                  <input
                    id="emby-pass"
                    type={showEmbyPass ? 'text' : 'password'}
                    className="input"
                    value={embyPassword}
                    onChange={(e) => setEmbyPassword(e.target.value)}
                    placeholder="仅用于向 Emby 换取 Token，不保存明文密码"
                  />
                  <button
                    type="button"
                    className="btn btn-icon"
                    aria-pressed={showEmbyPass}
                    aria-label={showEmbyPass ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowEmbyPass((v) => !v)}
                  >
                    {showEmbyPass ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="form-stack">
              <div className="field">
                <label htmlFor="emby-apikey">EMBY API KEY *</label>
                <div className="input-row">
                  <input
                    id="emby-apikey"
                    type="password"
                    className="input"
                    required
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="Emby 后台 → 高级 → API 密钥"
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={probing || !hostInput || !apiKey}
                    onClick={() => void handleProbeApiKey()}
                  >
                    {probing ? '读取中...' : '读取用户列表'}
                  </button>
                </div>
              </div>

              {probedUsers.length > 0 && (
                <div className="field">
                  <label htmlFor="emby-target-user">选择要同步的单个 Emby 用户 *</label>
                  <select
                    id="emby-target-user"
                    className="select"
                    required
                    value={selectedEmbyUserId}
                    onChange={(e) => setSelectedEmbyUserId(e.target.value)}
                  >
                    {probedUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={importHistory}
              onChange={(e) => setImportHistory(e.target.checked)}
            />
            <span>首次同步时导入 Emby 里已有的观影历史（按原播放日期还原；无日期的手动标记不会污染热力图）</span>
          </label>

          <div className="action-row">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={addingServer || (authMode === 'api_key' && !selectedEmbyUserId)}
            >
              <CheckCircle2 size={16} />
              <span>{addingServer ? '正在连接并获取媒体库...' : '验证并添加 Emby 服务器'}</span>
            </button>
            <InlineFeedback msg={addServerMsg} />
          </div>
        </form>
      </section>

      {/* Personal preferences */}
      <section className="card">
        <h2 className="section-title" style={{ marginBlockEnd: '0.9rem' }}>
          <Sliders size={18} /> 个人偏好设置
        </h2>
        <form onSubmit={handleSavePrefs} className="form-stack">
          <div className="field" style={{ maxInlineSize: '360px' }}>
            <label htmlFor="pref-name">显示昵称</label>
            <input
              id="pref-name"
              type="text"
              className="input"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>

          <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, fontSize: '0.88rem', marginBlockEnd: '0.45rem' }}>
              外观主题
            </legend>
            <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
              {(
                [
                  ['system', '跟随系统'],
                  ['light', '浅色模式'],
                  ['dark', '深色模式'],
                ] as Array<[ThemeChoice, string]>
              ).map(([val, label]) => (
                <label key={val} className="checkbox-row">
                  <input
                    type="radio"
                    name="themeChoice"
                    checked={theme === val}
                    onChange={() => {
                      setTheme(val);
                      applyThemeChoice(val);
                    }}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="action-row">
            <button type="submit" className="btn btn-primary" disabled={savingPrefs}>
              {savingPrefs ? '保存中...' : '保存个人设置'}
            </button>
            <InlineFeedback msg={prefsMsg} />
          </div>
        </form>
      </section>

      {/* Admin Settings */}
      {user.isAdmin && adminSettings && (
        <>
          {/* Global Sync Interval & Local Auth Policy */}
          <section className="card">
            <h2 className="section-title" style={{ marginBlockEnd: '0.75rem' }}>
              <Shield size={18} /> 管理员设置 · 全站轮询与本地登录开关
            </h2>

            <form onSubmit={handleSaveGlobalSync} className="form-stack">
              <div className="field" style={{ maxInlineSize: '360px' }}>
                <label htmlFor="admin-sync-interval">全站定时轮询间隔（分钟，1 ~ 1440，默认 60 分钟）</label>
                <input
                  id="admin-sync-interval"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  className="input"
                  value={globalSyncInterval}
                  onChange={(e) => setGlobalSyncInterval(e.target.value)}
                />
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={adminSettings.localAuthEnabled}
                  onChange={(e) => void handleToggleLocalAuth(e.target.checked)}
                />
                <span>
                  允许本地管理员账号密码登录（把你的 Authentik/Google 账号在下方设为管理员后，即可安全关闭此项）
                </span>
              </label>

              <div className="action-row">
                <button type="submit" className="btn btn-primary" disabled={savingPolicy}>
                  {savingPolicy ? '保存中...' : '保存轮询间隔'}
                </button>
                <InlineFeedback msg={policyMsg} />
              </div>
            </form>
          </section>

          {/* Admin OIDC Configuration */}
          <section className="card">
            <h2 className="section-title" style={{ marginBlockEnd: '0.6rem' }}>
              <Shield size={18} /> 管理员设置 · OIDC 登录与注册控制
            </h2>
            <p className="muted" style={{ margin: '0 0 1rem' }}>
              仅管理员可见。保存后立即生效，无需重启容器。普通用户只能通过此处启用的 Authentik 或 Google 登录。
            </p>

            <form onSubmit={handleSaveOidc} className="form-stack" style={{ gap: '1.25rem' }}>
              <div className="server-card">
                <div className="server-card-head">
                  <strong>Authentik（通用 OIDC）</strong>
                  <div className="lib-toggles">
                    <label className="checkbox-row" style={{ fontSize: '0.86rem' }}>
                      <input
                        type="checkbox"
                        checked={authkEnabled}
                        onChange={(e) => setAuthkEnabled(e.target.checked)}
                      />
                      <span>启用登录</span>
                    </label>
                    <label className="checkbox-row" style={{ fontSize: '0.86rem' }}>
                      <input
                        type="checkbox"
                        checked={authkAllowReg}
                        onChange={(e) => setAuthkAllowReg(e.target.checked)}
                      />
                      <span>允许新用户自动注册</span>
                    </label>
                  </div>
                </div>

                <div className="field">
                  <span className="muted" style={{ fontSize: '0.8rem' }}>
                    Authentik 后台 Redirect URI 请填：
                  </span>
                  <div className="code-copy-box">{adminSettings.authentik.callbackUrl}</div>
                </div>

                <div className="stats-two-col">
                  <div className="field">
                    <label htmlFor="authk-name">按钮名称</label>
                    <input
                      id="authk-name"
                      type="text"
                      className="input"
                      value={authkName}
                      onChange={(e) => setAuthkName(e.target.value)}
                      placeholder="Authentik"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="authk-issuer">Issuer URL</label>
                    <input
                      id="authk-issuer"
                      type="url"
                      className="input"
                      value={authkIssuer}
                      onChange={(e) => setAuthkIssuer(e.target.value)}
                      placeholder="https://auth.example.com/application/o/embytracktv"
                    />
                  </div>
                </div>

                <div className="stats-two-col">
                  <div className="field">
                    <label htmlFor="authk-cid">Client ID</label>
                    <input
                      id="authk-cid"
                      type="text"
                      className="input"
                      value={authkClientId}
                      onChange={(e) => setAuthkClientId(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="authk-csec">Client Secret</label>
                    <input
                      id="authk-csec"
                      type="password"
                      className="input"
                      value={authkSecret}
                      onChange={(e) => setAuthkSecret(e.target.value)}
                      placeholder={
                        adminSettings.authentik.hasClientSecret
                          ? '已加密保存（留空则保持不变）'
                          : '填写 Client Secret'
                      }
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="authk-scopes">Scopes</label>
                  <input
                    id="authk-scopes"
                    type="text"
                    className="input"
                    value={authkScopes}
                    onChange={(e) => setAuthkScopes(e.target.value)}
                  />
                </div>
              </div>

              <div className="server-card">
                <div className="server-card-head">
                  <strong>Google 登录</strong>
                  <div className="lib-toggles">
                    <label className="checkbox-row" style={{ fontSize: '0.86rem' }}>
                      <input
                        type="checkbox"
                        checked={googleEnabled}
                        onChange={(e) => setGoogleEnabled(e.target.checked)}
                      />
                      <span>启用登录</span>
                    </label>
                    <label className="checkbox-row" style={{ fontSize: '0.86rem' }}>
                      <input
                        type="checkbox"
                        checked={googleAllowReg}
                        onChange={(e) => setGoogleAllowReg(e.target.checked)}
                      />
                      <span>允许新用户注册（公网建议关闭防陌生人注册）</span>
                    </label>
                  </div>
                </div>

                <div className="field">
                  <span className="muted" style={{ fontSize: '0.8rem' }}>
                    Google Cloud Console 回调地址（Authorized redirect URI）请填：
                  </span>
                  <div className="code-copy-box">{adminSettings.google.callbackUrl}</div>
                </div>

                <div className="stats-two-col">
                  <div className="field">
                    <label htmlFor="google-cid">Client ID</label>
                    <input
                      id="google-cid"
                      type="text"
                      className="input"
                      value={googleClientId}
                      onChange={(e) => setGoogleClientId(e.target.value)}
                      placeholder="xxx.apps.googleusercontent.com"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="google-csec">Client Secret</label>
                    <input
                      id="google-csec"
                      type="password"
                      className="input"
                      value={googleSecret}
                      onChange={(e) => setGoogleSecret(e.target.value)}
                      placeholder={
                        adminSettings.google.hasClientSecret
                          ? '已加密保存（留空则保持不变）'
                          : '填写 Client Secret'
                      }
                    />
                  </div>
                </div>
              </div>

              <div className="action-row">
                <button type="submit" className="btn btn-primary" disabled={savingOidc}>
                  {savingOidc ? '保存中...' : '保存 Authentik / Google 登录配置'}
                </button>
                <InlineFeedback msg={oidcMsg} />
              </div>
            </form>
          </section>

          {/* Admin User Roles Management */}
          <section className="card">
            <div className="section-header" style={{ marginBlockEnd: '0.65rem' }}>
              <h2 className="section-title">
                <Users size={18} /> 用户与管理员权限管理
              </h2>
              <InlineFeedback msg={usersMsg} />
            </div>
            <p className="muted" style={{ margin: '0 0 0.85rem' }}>
              通过 Authentik 或 Google 新注册的账号默认为普通账户，你可以在此处手动将其提升为管理员；本地管理员权限不可撤销。
            </p>
            <div className="lib-table">
              {adminUsers.map((u) => (
                <div key={u.id} className="lib-row">
                  <div>
                    <strong style={{ fontSize: '0.92rem' }}>{u.displayName}</strong>
                    <span className="muted" style={{ marginInlineStart: '0.45rem', fontSize: '0.8rem' }}>
                      @{u.username}
                      {u.email ? ` · ${u.email}` : ''}
                    </span>
                    <span className="tag" style={{ marginInlineStart: '0.45rem' }}>
                      {u.authProvider === 'local'
                        ? '本地管理员'
                        : u.authProvider === 'authentik'
                          ? 'Authentik'
                          : 'Google'}
                    </span>
                    {u.isAdmin && (
                      <span className="tag tag-accent" style={{ marginInlineStart: '0.35rem' }}>
                        管理员
                      </span>
                    )}
                  </div>
                  {u.authProvider === 'local' ? (
                    <span className="muted" style={{ fontSize: '0.8rem' }}>
                      初始管理员（不可撤销）
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={`btn btn-sm ${u.isAdmin ? '' : 'btn-primary'}`}
                      onClick={() => void handleToggleUserAdmin(u)}
                    >
                      {u.isAdmin ? '取消管理员' : '设为管理员'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      <footer style={{ textAlign: 'center', paddingBlock: '0.5rem 1rem' }}>
        <a
          href={`${repoUrl}/releases`}
          target="_blank"
          rel="noopener noreferrer"
          className="version-pill"
          style={{ padding: '0.35rem 0.75rem', fontSize: '0.82rem' }}
        >
          <span>EmbyTracktv v{version} · 前往 GitHub 查看项目与版本更新</span>
          <ExternalLink size={13} />
        </a>
      </footer>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="移除这台 Emby 服务器？"
        description={
          deleteTarget ? `确定移除「${deleteTarget.name}」吗？系统将停止同步该服务器。` : ''
        }
        confirmLabel="确认移除"
        destructive
        extraCheckboxLabel="保留这台服务器已经同步过的观影历史记录"
        extraCheckboxChecked={keepHistoryOnDelete}
        onExtraCheckboxChange={setKeepHistoryOnDelete}
        onConfirm={() => void handleDeleteServer()}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
