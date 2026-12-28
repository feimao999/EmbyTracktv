import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  Image as ImageIcon,
  Link2,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Sliders,
  Trash2,
  Unlink,
  Users,
} from 'lucide-react';
import {
  AdminSettings,
  api,
  AvailableOidcProvider,
  EmbyServerInfo,
  formatDateTime,
  ImageCacheStats,
  ImageSourcePriority,
  LibraryInfo,
  UserProfile,
} from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ModalDialog } from '../components/ModalDialog';

interface SettingsPageProps {
  user: UserProfile;
  version: string;
  repoUrl: string;
  availableOidcProviders: AvailableOidcProvider[];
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

function splitUrlProtocol(url: string): { protocol: 'http://' | 'https://'; host: string } {
  const trimmed = url.trim();
  if (/^https:\/\//i.test(trimmed)) {
    return { protocol: 'https://', host: trimmed.slice(8) };
  }
  if (/^http:\/\//i.test(trimmed)) {
    return { protocol: 'http://', host: trimmed.slice(7) };
  }
  return { protocol: 'http://', host: trimmed };
}

function buildEmbyUrl(protocol: 'http://' | 'https://', rawHost: string): string {
  const trimmed = rawHost.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${protocol}${trimmed}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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
  availableOidcProviders,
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
  const [editServerMsg, setEditServerMsg] = useState<InlineMsg>(null);
  const [prefsMsg, setPrefsMsg] = useState<InlineMsg>(null);
  const [identitiesMsg, setIdentitiesMsg] = useState<InlineMsg>(null);
  const [oidcMsg, setOidcMsg] = useState<InlineMsg>(null);
  const [oidcModalMsg, setOidcModalMsg] = useState<InlineMsg>(null);
  const [policyMsg, setPolicyMsg] = useState<InlineMsg>(null);
  const [tmdbMsg, setTmdbMsg] = useState<InlineMsg>(null);
  const [cacheMsg, setCacheMsg] = useState<InlineMsg>(null);
  const [usersMsg, setUsersMsg] = useState<InlineMsg>(null);

  // Secondary modals open state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editingServerId, setEditingServerId] = useState<number | null>(null);
  const [oidcModalOpen, setOidcModalOpen] = useState(false);

  // Add Emby modal form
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
  const [addingServer, setAddingServer] = useState(false);

  // Edit Emby modal form
  const [editName, setEditName] = useState('');
  const [editProtocol, setEditProtocol] = useState<'http://' | 'https://'>('http://');
  const [editHost, setEditHost] = useState('');
  const [editEnabled, setEditEnabled] = useState(true);
  const [editAuthMode, setEditAuthMode] = useState<'user_token' | 'api_key'>('user_token');
  const [editChangeCreds, setEditChangeCreds] = useState(false);
  const [editUsername, setEditUsername] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [showEditPass, setShowEditPass] = useState(false);
  const [editApiKey, setEditApiKey] = useState('');
  const [editProbedUsers, setEditProbedUsers] = useState<Array<{ id: string; name: string }>>([]);
  const [editSelectedEmbyUserId, setEditSelectedEmbyUserId] = useState('');
  const [editProbing, setEditProbing] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Confirm dialogs
  const [deleteTarget, setDeleteTarget] = useState<EmbyServerInfo | null>(null);
  const [keepHistoryOnDelete, setKeepHistoryOnDelete] = useState(true);
  const [deleteUserTarget, setDeleteUserTarget] = useState<UserProfile | null>(null);
  const [unlinkTarget, setUnlinkTarget] = useState<{ id: 'authentik' | 'google'; name: string } | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const [clearCacheConfirmOpen, setClearCacheConfirmOpen] = useState(false);

  // Personal preferences
  const [displayName, setDisplayName] = useState(user.displayName);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [theme, setTheme] = useState<ThemeChoice>(readThemeChoice);

  // Admin state
  const [adminUsers, setAdminUsers] = useState<UserProfile[]>([]);
  const [savingOidc, setSavingOidc] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [globalSyncInterval, setGlobalSyncInterval] = useState(
    String(adminSettings?.syncIntervalMinutes ?? 10),
  );
  const [imageCacheStats, setImageCacheStats] = useState<ImageCacheStats | null>(null);
  const [cacheTtlDays, setCacheTtlDays] = useState(
    String(adminSettings?.imageCacheTtlDays ?? 7),
  );
  const [savingCache, setSavingCache] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [tmdbApiKeyInput, setTmdbApiKeyInput] = useState('');
  const [showTmdbKey, setShowTmdbKey] = useState(false);
  const [imageSourcePriority, setImageSourcePriority] = useState<ImageSourcePriority>(
    adminSettings?.tmdb?.imageSourcePriority ?? 'tmdb_first',
  );
  const [savingTmdb, setSavingTmdb] = useState(false);
  const [testingTmdb, setTestingTmdb] = useState(false);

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
    setGlobalSyncInterval(String(adminSettings.syncIntervalMinutes ?? 10));
    setCacheTtlDays(String(adminSettings.imageCacheTtlDays ?? 7));
    if (adminSettings.tmdb) {
      setImageSourcePriority(adminSettings.tmdb.imageSourcePriority);
    }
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

  const loadImageCacheStats = useCallback(async () => {
    if (!user.isAdmin) return;
    const res = await api.getAdminImageCache().catch(() => null);
    if (res) {
      setImageCacheStats(res);
      setCacheTtlDays(String(res.ttlDays));
    }
  }, [user.isAdmin]);

  useEffect(() => {
    void loadServers();
    void loadAdminUsers();
    void loadImageCacheStats();
  }, [loadServers, loadAdminUsers, loadImageCacheStats]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linkOk = params.get('link_ok');
    const linkErr = params.get('link_error');
    if (linkOk || linkErr) {
      if (linkOk) {
        setIdentitiesMsg({ type: 'info', text: `已成功绑定 ${linkOk} 登录方式！` });
      } else if (linkErr) {
        setIdentitiesMsg({ type: 'error', text: linkErr });
      }
      window.history.replaceState({}, '', '/settings');
    }
  }, []);

  const editingServer = servers.find((s) => s.id === editingServerId) || null;

  const openAddServerModal = () => {
    setAddServerMsg(null);
    setAuthMode('user_token');
    setProtocol('http://');
    setHostInput('');
    setServerAlias('');
    setEmbyUsername('');
    setEmbyPassword('');
    setShowEmbyPass(false);
    setApiKey('');
    setProbedUsers([]);
    setSelectedEmbyUserId('');
    setAddModalOpen(true);
  };

  const openEditServerModal = (srv: EmbyServerInfo) => {
    const parsed = splitUrlProtocol(srv.baseUrl);
    setEditServerMsg(null);
    setEditName(srv.name);
    setEditProtocol(parsed.protocol);
    setEditHost(parsed.host);
    setEditEnabled(srv.enabled);
    setEditAuthMode(srv.authMode);
    setEditChangeCreds(false);
    setEditUsername(srv.embyUsername || '');
    setEditPassword('');
    setShowEditPass(false);
    setEditApiKey('');
    setEditProbedUsers([]);
    setEditSelectedEmbyUserId(srv.embyUserId);
    setEditingServerId(srv.id);
  };

  const openOidcModal = () => {
    if (adminSettings) {
      setAuthkEnabled(adminSettings.authentik.enabled);
      setAuthkAllowReg(adminSettings.authentik.allowRegister);
      setAuthkName(adminSettings.authentik.name);
      setAuthkIssuer(adminSettings.authentik.issuer);
      setAuthkClientId(adminSettings.authentik.clientId);
      setAuthkSecret('');
      setAuthkScopes(adminSettings.authentik.scopes);
      setGoogleEnabled(adminSettings.google.enabled);
      setGoogleAllowReg(adminSettings.google.allowRegister);
      setGoogleClientId(adminSettings.google.clientId);
      setGoogleSecret('');
    }
    setOidcModalMsg(null);
    setOidcModalOpen(true);
  };

  const handleHostChange = (
    val: string,
    setProto: (p: 'http://' | 'https://') => void,
    setHost: (h: string) => void,
  ) => {
    if (val.toLowerCase().startsWith('https://')) {
      setProto('https://');
      setHost(val.slice(8));
    } else if (val.toLowerCase().startsWith('http://')) {
      setProto('http://');
      setHost(val.slice(7));
    } else {
      setHost(val);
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

  const handleEditProbeApiKey = async () => {
    setEditServerMsg(null);
    setEditProbing(true);
    try {
      const fullUrl = buildEmbyUrl(editProtocol, editHost);
      const res = await api.probeApiKey(fullUrl, editApiKey);
      setEditProbedUsers(res.users);
      if (res.users.length > 0) setEditSelectedEmbyUserId(res.users[0].id);
      setEditServerMsg({
        type: 'info',
        text: `连接成功，发现 ${res.users.length} 个 Emby 用户，请选择要绑定的用户。`,
      });
    } catch (err) {
      setEditServerMsg({ type: 'error', text: err instanceof Error ? err.message : '验证失败' });
    } finally {
      setEditProbing(false);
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
            }
          : {
              authMode: 'user_token',
              baseUrl: fullUrl,
              name: serverAlias || undefined,
              username: embyUsername,
              password: embyPassword,
            },
      );
      setAddModalOpen(false);
      setServersMsg({
        type: 'info',
        text: '添加成功，已记录基线并将从现在起自动追踪你的观影记录！',
      });
      await loadServers();
      onSyncStarted();
    } catch (err) {
      setAddServerMsg({ type: 'error', text: err instanceof Error ? err.message : '添加失败' });
    } finally {
      setAddingServer(false);
    }
  };

  const handleSaveEditServer = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingServer) return;
    setEditServerMsg(null);
    setSavingEdit(true);
    try {
      const fullUrl = buildEmbyUrl(editProtocol, editHost);
      const payload: Parameters<typeof api.updateServer>[1] = {
        name: editName.trim(),
        baseUrl: fullUrl,
        enabled: editEnabled,
      };

      if (editChangeCreds) {
        payload.authMode = editAuthMode;
        if (editAuthMode === 'user_token') {
          payload.username = editUsername.trim();
          payload.password = editPassword;
        } else {
          const chosenUser = editProbedUsers.find((u) => u.id === editSelectedEmbyUserId);
          payload.apiKey = editApiKey.trim();
          payload.embyUserId = editSelectedEmbyUserId;
          if (chosenUser) payload.embyUsername = chosenUser.name;
        }
      }

      await api.updateServer(editingServer.id, payload);
      setEditChangeCreds(false);
      setEditPassword('');
      setEditApiKey('');
      await loadServers();
      onDataChanged();
      setEditServerMsg({ type: 'info', text: '服务器配置已更新并生效。' });
      setServersMsg({ type: 'info', text: `已更新「${editName.trim() || editingServer.name}」的配置。` });
    } catch (err) {
      setEditServerMsg({ type: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSyncServer = async (id: number) => {
    setServersMsg(null);
    try {
      await api.syncServer(id, false);
      setServersMsg({
        type: 'info',
        text: '已触发后台增量同步，完成后页面将自动刷新。',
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
    if (editingServerId === deleteTarget.id) setEditingServerId(null);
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
    setOidcModalMsg(null);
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
      setOidcModalOpen(false);
      setOidcMsg({ type: 'info', text: 'Authentik / Google 登录配置已保存并立即生效！' });
    } catch (err) {
      setOidcModalMsg({ type: 'error', text: err instanceof Error ? err.message : '保存失败' });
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

  const handleSaveImageCache = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCache(true);
    setCacheMsg(null);
    try {
      const days = Number(cacheTtlDays);
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        setCacheMsg({ type: 'error', text: '请输入 1 ~ 365 之间的天数' });
        return;
      }
      const updated = await api.updateAdminSettings({ imageCacheTtlDays: days });
      onAdminUpdated(updated);
      await loadImageCacheStats();
      setCacheMsg({
        type: 'info',
        text: `已保存：超过 ${updated.imageCacheTtlDays ?? days} 天未访问的图片将自动清理。`,
      });
    } catch (err) {
      setCacheMsg({ type: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSavingCache(false);
    }
  };

  const handleConfirmClearImageCache = async () => {
    setClearingCache(true);
    setCacheMsg(null);
    try {
      const res = await api.clearAdminImageCache();
      setClearCacheConfirmOpen(false);
      setImageCacheStats(res.stats);
      setCacheMsg({
        type: 'info',
        text:
          res.deletedCount > 0
            ? `已清空 ${res.deletedCount} 张图片（释放 ${formatBytes(res.deletedBytes)}）。`
            : '当前图片缓存已为空。',
      });
    } catch (err) {
      setClearCacheConfirmOpen(false);
      setCacheMsg({ type: 'error', text: err instanceof Error ? err.message : '清空失败' });
    } finally {
      setClearingCache(false);
    }
  };

  const handleSaveTmdb = async (e: FormEvent) => {
    e.preventDefault();
    setSavingTmdb(true);
    setTmdbMsg(null);
    try {
      const updated = await api.updateAdminSettings({
        tmdb: {
          apiKey: tmdbApiKeyInput.trim() || undefined,
          imageSourcePriority,
        },
      });
      setTmdbApiKeyInput('');
      onAdminUpdated(updated);
      onDataChanged();
      setTmdbMsg({
        type: 'info',
        text: 'TMDB 海报源配置已保存并立即生效！',
      });
    } catch (err) {
      setTmdbMsg({ type: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSavingTmdb(false);
    }
  };

  const handleTestTmdb = async () => {
    setTestingTmdb(true);
    setTmdbMsg(null);
    try {
      await api.testTmdbApiKey(tmdbApiKeyInput.trim() || undefined);
      setTmdbMsg({ type: 'info', text: 'TMDB API 连接测试通过，可正常拉取海报与剧照！' });
    } catch (err) {
      setTmdbMsg({ type: 'error', text: err instanceof Error ? err.message : 'TMDB 连接测试失败' });
    } finally {
      setTestingTmdb(false);
    }
  };

  const handleClearTmdbKey = async () => {
    setSavingTmdb(true);
    setTmdbMsg(null);
    try {
      const updated = await api.updateAdminSettings({
        tmdb: { clearApiKey: true },
      });
      setTmdbApiKeyInput('');
      onAdminUpdated(updated);
      onDataChanged();
      setTmdbMsg({
        type: 'info',
        text:
          updated.tmdb?.keySource === 'env'
            ? '已清除网页保存的 Key，当前回退使用环境变量 TMDB_API_KEY。'
            : '已清除 TMDB API Key，当前仅从 Emby 拉取图片。',
      });
    } catch (err) {
      setTmdbMsg({ type: 'error', text: err instanceof Error ? err.message : '清除失败' });
    } finally {
      setSavingTmdb(false);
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

  const handleConfirmUnlinkIdentity = async () => {
    if (!unlinkTarget) return;
    setUnlinking(true);
    setIdentitiesMsg(null);
    try {
      const res = await api.unlinkIdentity(unlinkTarget.id);
      const removedName = unlinkTarget.name;
      setUnlinkTarget(null);
      onUserUpdated(res.user);
      if (user.isAdmin) {
        void loadAdminUsers();
      }
      setIdentitiesMsg({ type: 'info', text: `已解绑 ${removedName} 登录方式。` });
    } catch (err) {
      setUnlinkTarget(null);
      setIdentitiesMsg({ type: 'error', text: err instanceof Error ? err.message : '解绑失败' });
    } finally {
      setUnlinking(false);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!deleteUserTarget) return;
    setUsersMsg(null);
    try {
      const res = await api.deleteAdminUser(deleteUserTarget.id);
      const deletedName = deleteUserTarget.displayName;
      setDeleteUserTarget(null);
      await loadAdminUsers();
      setUsersMsg({
        type: 'info',
        text: `已删除用户「${deletedName}」，同时清除了 ${res.deletedServers} 台服务器与 ${res.deletedWatchEvents} 条观影记录。`,
      });
    } catch (err) {
      setDeleteUserTarget(null);
      setUsersMsg({ type: 'error', text: err instanceof Error ? err.message : '删除用户失败' });
    }
  };

  return (
    <div className="form-stack" style={{ gap: '1.35rem' }}>
      <div className="section-header" style={{ marginBlockEnd: 0 }}>
        <h1 style={{ margin: 0, fontSize: '1.25rem' }}>设置</h1>
        <button type="button" className="btn btn-sm" onClick={onLogout}>
          <LogOut size={15} /> 退出登录
        </button>
      </div>

      {/* Connected Emby servers (compact cards + Add/Edit secondary modals) */}
      <section className="card form-stack">
        <div className="section-header" style={{ marginBlockEnd: 0 }}>
          <h2 className="section-title">
            <Server size={18} /> 已绑定的 Emby 服务器
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
            <InlineFeedback msg={serversMsg} />
            <button type="button" className="btn btn-primary btn-sm" onClick={openAddServerModal}>
              <Plus size={15} />
              <span>添加 Emby 服务器</span>
            </button>
          </div>
        </div>

        {loadingServers ? (
          <div className="muted">加载服务器列表...</div>
        ) : servers.length === 0 ? (
          <div className="empty-state" style={{ paddingBlock: '1.5rem' }}>
            <span>尚未添加任何 Emby 服务器</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={openAddServerModal}>
              <Plus size={15} /> 添加第一台 Emby 服务器
            </button>
          </div>
        ) : (
          <div className="lib-table">
            {servers.map((srv) => {
              const visibleCount = srv.libraries.filter((l) => l.syncEnabled && l.isVisible).length;
              return (
                <article key={srv.id} className="server-card">
                  <div className="server-card-head">
                    <div style={{ minInlineSize: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                        <strong>{srv.name}</strong>
                        <span className="tag">{srv.authMode === 'api_key' ? 'EMBY API KEY' : '账号密码'}</span>
                        {srv.embyUsername && <span className="tag tag-accent">{srv.embyUsername}</span>}
                        {!srv.enabled && <span className="tag tag-danger">已暂停</span>}
                      </div>
                      <div className="muted" style={{ fontSize: '0.82rem', marginBlockStart: '0.25rem' }}>
                        {srv.baseUrl} · 显示 {visibleCount}/{srv.libraries.length} 个媒体库 · 上次同步：
                        {formatDateTime(srv.lastSyncAt)}
                        {srv.lastSyncStatus === 'error' && (
                          <span style={{ color: 'var(--danger)' }}> · 失败：{srv.lastSyncError}</span>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void handleSyncServer(srv.id)}
                      >
                        <RefreshCw size={14} />
                        <span>同步</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => openEditServerModal(srv)}
                      >
                        <Pencil size={14} />
                        <span>编辑</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => {
                          setKeepHistoryOnDelete(true);
                          setDeleteTarget(srv);
                        }}
                      >
                        <Trash2 size={14} />
                        <span>移除</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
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

      {/* Linked Login Methods */}
      <section className="card">
        <div className="section-header" style={{ marginBlockEnd: '0.65rem' }}>
          <h2 className="section-title">
            <Link2 size={18} /> 登录方式与账号绑定
          </h2>
          <InlineFeedback msg={identitiesMsg} />
        </div>

        {user.authProvider === 'local' ? (
          <div className="lib-table">
            <div className="lib-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.92rem' }}>本地管理员账号</strong>
                <span className="tag tag-accent">@{user.username}</span>
              </div>
              <span className="muted" style={{ fontSize: '0.8rem' }}>
                系统兜底账号，不支持绑定第三方 OIDC
              </span>
            </div>
          </div>
        ) : (
          <>
            <p className="muted" style={{ margin: '0 0 0.85rem', fontSize: '0.86rem' }}>
              可在此将多个第三方登录方式绑定到当前账号（同一已验证邮箱登录时也会自动合并为同一账号），共享全部 Emby 服务器与观影历史。
            </p>
            <div className="lib-table">
              {(
                [
                  {
                    id: 'authentik' as const,
                    defaultName: 'Authentik',
                  },
                  {
                    id: 'google' as const,
                    defaultName: 'Google',
                  },
                ]
              ).map(({ id, defaultName }) => {
                const providerInfo = availableOidcProviders.find((p) => p.id === id);
                const label = providerInfo?.name || defaultName;
                const enabled = providerInfo?.enabled ?? false;
                const identities = user.identities || [];
                const bound = identities.find((item) => item.provider === id);
                const canUnlink = identities.length > 1;

                return (
                  <div key={id} className="lib-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '0.92rem' }}>{label}</strong>
                      {bound ? (
                        <>
                          <span className="tag tag-accent">已绑定</span>
                          <span className="muted" style={{ fontSize: '0.82rem' }}>
                            {bound.email || bound.displayName || '已关联'}
                          </span>
                        </>
                      ) : (
                        <span className="tag">{enabled ? '未绑定' : '未启用'}</span>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      {bound ? (
                        canUnlink ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={unlinking}
                            onClick={() => setUnlinkTarget({ id, name: label })}
                          >
                            <Unlink size={14} />
                            <span>解绑</span>
                          </button>
                        ) : (
                          <span className="muted" style={{ fontSize: '0.8rem' }}>
                            唯一登录方式（不可解绑）
                          </span>
                        )
                      ) : enabled ? (
                        <a href={`/api/auth/oidc/${id}/link`} className="btn btn-sm btn-primary">
                          <Link2 size={14} />
                          <span>绑定 {label}</span>
                        </a>
                      ) : (
                        <span className="muted" style={{ fontSize: '0.8rem' }}>
                          管理员尚未启用
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Admin Settings */}
      {user.isAdmin && adminSettings && (
        <>
          {/* Global Sync Interval */}
          <section className="card">
            <h2 className="section-title" style={{ marginBlockEnd: '0.75rem' }}>
              <Shield size={18} /> 管理员设置 · 全站定时轮询
            </h2>

            <form onSubmit={handleSaveGlobalSync} className="form-stack">
              <div className="field" style={{ maxInlineSize: '360px' }}>
                <label htmlFor="admin-sync-interval">全站定时轮询间隔（分钟，1 ~ 1440，默认 10 分钟）</label>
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

              <div className="action-row">
                <button type="submit" className="btn btn-primary" disabled={savingPolicy}>
                  {savingPolicy ? '保存中...' : '保存轮询间隔'}
                </button>
                <InlineFeedback msg={policyMsg} />
              </div>
            </form>
          </section>

          {/* TMDB Poster Source Configuration */}
          <section className="card">
            <div className="section-header" style={{ marginBlockEnd: '0.5rem' }}>
              <h2 className="section-title">
                <ImageIcon size={18} /> 管理员设置 · TMDB 海报源
              </h2>
              <span className={`tag ${adminSettings.tmdb?.hasApiKey ? 'tag-accent' : ''}`}>
                {adminSettings.tmdb?.keySource === 'db'
                  ? '已配置（网页设置）'
                  : adminSettings.tmdb?.keySource === 'env'
                    ? '已配置（环境变量）'
                    : '未配置'}
              </span>
            </div>
            <p className="muted" style={{ margin: '0 0 0.85rem', fontSize: '0.86rem' }}>
              接入 TMDB API 后，即使看完的视频已从 Emby 删除或移动路径，观影历史也能直接按需从 TMDB 拉取海报与单集剧照；缓存与自动清理策略完全与 Emby 图片共用。
            </p>

            <form onSubmit={handleSaveTmdb} className="form-stack">
              <div className="field" style={{ maxInlineSize: '520px' }}>
                <label htmlFor="admin-tmdb-key">
                  TMDB API Key（支持 v3 API Key 或 v4 Read Access Token）
                </label>
                <div className="input-row">
                  <input
                    id="admin-tmdb-key"
                    type={showTmdbKey ? 'text' : 'password'}
                    className="input"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={tmdbApiKeyInput}
                    onChange={(e) => setTmdbApiKeyInput(e.target.value)}
                    placeholder={
                      adminSettings.tmdb?.hasApiKey
                        ? '已保存（留空则保持当前 Key 不变）'
                        : '输入 TMDB API Key 或 Read Access Token'
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-icon"
                    aria-pressed={showTmdbKey}
                    aria-label={showTmdbKey ? '隐藏 TMDB Key' : '显示 TMDB Key'}
                    onClick={() => setShowTmdbKey((v) => !v)}
                  >
                    {showTmdbKey ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
                <legend style={{ fontWeight: 600, fontSize: '0.86rem', marginBlockEnd: '0.45rem' }}>
                  图片来源优先级（仅在已配置 TMDB Key 时生效）
                </legend>
                <div className="form-stack" style={{ gap: '0.45rem' }}>
                  <label className="checkbox-row">
                    <input
                      type="radio"
                      name="imageSourcePriority"
                      checked={imageSourcePriority === 'tmdb_first'}
                      onChange={() => setImageSourcePriority('tmdb_first')}
                    />
                    <span>TMDB 优先（推荐：优先从 TMDB 按需拉取，删片不影响历史海报；TMDB 缺图再回退 Emby）</span>
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="radio"
                      name="imageSourcePriority"
                      checked={imageSourcePriority === 'emby_first'}
                      onChange={() => setImageSourcePriority('emby_first')}
                    />
                    <span>Emby 优先（Emby 无图或视频已删除时自动回退 TMDB）</span>
                  </label>
                </div>
              </fieldset>

              <div className="action-row">
                <button type="submit" className="btn btn-primary" disabled={savingTmdb}>
                  {savingTmdb ? '保存中...' : '保存 TMDB 配置'}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={testingTmdb || (!tmdbApiKeyInput.trim() && !adminSettings.tmdb?.hasApiKey)}
                  onClick={() => void handleTestTmdb()}
                >
                  {testingTmdb ? '测试中...' : '测试连接'}
                </button>
                {adminSettings.tmdb?.keySource === 'db' && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={savingTmdb}
                    onClick={() => void handleClearTmdbKey()}
                  >
                    清除网页 Key
                  </button>
                )}
                <InlineFeedback msg={tmdbMsg} />
              </div>
            </form>
          </section>

          {/* Image Cache Management */}
          <section className="card">
            <h2 className="section-title" style={{ marginBlockEnd: '0.5rem' }}>
              <HardDrive size={18} /> 管理员设置 · 图片缓存管理
            </h2>
            <p className="muted" style={{ margin: '0 0 0.85rem', fontSize: '0.86rem' }}>
              无论是 TMDB 还是 Emby，后台定时轮询都不会批量下载图片，仅在打开网页浏览时按需缓存压缩小图；长时间未访问的旧图会自动清理释放磁盘，下次翻阅历史时再按需重新拉取。
            </p>

            <div className="server-card" style={{ marginBlockEnd: '0.9rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <strong>当前磁盘占用</strong>
                  <span className="tag tag-accent">
                    {imageCacheStats ? formatBytes(imageCacheStats.totalBytes) : '加载中...'}
                  </span>
                  {imageCacheStats && (
                    <span className="tag">{imageCacheStats.fileCount} 张图片</span>
                  )}
                </div>
                <span className="muted" style={{ fontSize: '0.8rem' }}>
                  容量上限 {imageCacheStats?.maxMb ?? adminSettings.imageCacheMaxMb ?? 200} MB
                  {imageCacheStats?.lastCleanupAt
                    ? ` · 上次自动清理：${formatDateTime(imageCacheStats.lastCleanupAt)}`
                    : ''}
                </span>
              </div>
            </div>

            <form onSubmit={handleSaveImageCache} className="form-stack">
              <div className="field" style={{ maxInlineSize: '360px' }}>
                <label htmlFor="admin-cache-ttl">未访问图片自动清理天数（1 ~ 365，默认 7 天）</label>
                <input
                  id="admin-cache-ttl"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  className="input"
                  value={cacheTtlDays}
                  onChange={(e) => setCacheTtlDays(e.target.value)}
                />
              </div>

              <div className="action-row">
                <button type="submit" className="btn btn-primary" disabled={savingCache}>
                  {savingCache ? '保存中...' : '保存清理策略'}
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={clearingCache}
                  onClick={() => setClearCacheConfirmOpen(true)}
                >
                  <Trash2 size={14} />
                  <span>{clearingCache ? '清空中...' : '立即清空缓存'}</span>
                </button>
                <InlineFeedback msg={cacheMsg} />
              </div>
            </form>
          </section>

          {/* Admin OIDC Configuration (compact summary + secondary modal) */}
          <section className="card form-stack">
            <div className="section-header" style={{ marginBlockEnd: 0 }}>
              <h2 className="section-title">
                <Shield size={18} /> 管理员设置 · OIDC 登录与注册控制
              </h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                <InlineFeedback msg={oidcMsg} />
                <button type="button" className="btn btn-primary btn-sm" onClick={openOidcModal}>
                  <Pencil size={14} />
                  <span>修改配置</span>
                </button>
              </div>
            </div>

            <div className="stats-two-col">
              <div className="server-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <strong>{adminSettings.authentik.name || 'Authentik'}（OIDC）</strong>
                  <span className={`tag ${adminSettings.authentik.enabled ? 'tag-accent' : ''}`}>
                    {adminSettings.authentik.enabled ? '已启用' : '未启用'}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: '0.82rem' }}>
                  新用户自动注册：{adminSettings.authentik.allowRegister ? '允许' : '已禁止'}
                  {adminSettings.authentik.issuer ? ` · ${adminSettings.authentik.issuer}` : ' · 尚未配置 Issuer'}
                </div>
              </div>

              <div className="server-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <strong>Google 登录</strong>
                  <span className={`tag ${adminSettings.google.enabled ? 'tag-accent' : ''}`}>
                    {adminSettings.google.enabled ? '已启用' : '未启用'}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: '0.82rem' }}>
                  新用户自动注册：{adminSettings.google.allowRegister ? '允许' : '已禁止'}
                  {adminSettings.google.clientId ? ' · 已填写 Client ID' : ' · 尚未配置 Client ID'}
                </div>
              </div>
            </div>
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
              通过 Authentik 或 Google 新注册的账号默认为普通账户，可在此处授权或删除用户（删除用户会同步清除其全部 Emby 配置与观影记录）。本地管理员登录开关请在 docker-compose.yml 中通过 <code>ALLOW_LOCAL_AUTH</code> 控制。
            </p>
            <div className="lib-table">
              {adminUsers.map((u) => {
                const isSelf = u.id === user.id;
                const isLocal = u.authProvider === 'local';
                return (
                  <div key={u.id} className="lib-row">
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem' }}>
                      <strong style={{ fontSize: '0.92rem' }}>{u.displayName}</strong>
                      <span className="muted" style={{ fontSize: '0.8rem' }}>
                        @{u.username}
                        {u.email ? ` · ${u.email}` : ''}
                      </span>
                      {isLocal ? (
                        <span className="tag">本地管理员</span>
                      ) : (
                        (u.identities && u.identities.length > 0
                          ? u.identities.map((id) => id.provider)
                          : [u.authProvider]
                        ).map((prov) => (
                          <span key={prov} className="tag">
                            {prov === 'authentik' ? 'Authentik' : prov === 'google' ? 'Google' : prov}
                          </span>
                        ))
                      )}
                      {u.isAdmin && <span className="tag tag-accent">管理员</span>}
                      {isLocal && !adminSettings.localAuthEnabled && (
                        <span className="tag tag-danger">已禁用</span>
                      )}
                      {isSelf && <span className="tag">当前账号</span>}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      {isLocal ? (
                        <span className="muted" style={{ fontSize: '0.8rem' }}>
                          {adminSettings.localAuthEnabled ? '初始管理员（不可撤销/删除）' : '登录已禁用（不可撤销/删除）'}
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

                      {!isSelf && !isLocal && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setDeleteUserTarget(u)}
                        >
                          <Trash2 size={14} /> 删除
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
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

      {/* Modal: Add Emby Server */}
      <ModalDialog
        open={addModalOpen}
        title="添加 Emby 服务器"
        subtitle="绑定后将记录当前基线，从现在起自动追踪后续新观看与二刷记录"
        onClose={() => setAddModalOpen(false)}
      >
        <form onSubmit={handleAddServer} className="form-stack">
          <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, fontSize: '0.88rem', marginBlockEnd: '0.45rem' }}>
              认证方式
            </legend>
            <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
              <label className="checkbox-row">
                <input
                  type="radio"
                  name="addEmbyAuthMode"
                  checked={authMode === 'user_token'}
                  onChange={() => setAuthMode('user_token')}
                />
                <span>账号密码</span>
              </label>
              <label className="checkbox-row">
                <input
                  type="radio"
                  name="addEmbyAuthMode"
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
                  autoFocus
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={hostInput}
                  onChange={(e) => handleHostChange(e.target.value, setProtocol, setHostInput)}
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
                    placeholder="仅用于换取 Token，不保存明文密码"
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

          <div className="action-row" style={{ justifyContent: 'space-between' }}>
            <InlineFeedback msg={addServerMsg} />
            <div style={{ display: 'flex', gap: '0.5rem', marginInlineStart: 'auto' }}>
              <button type="button" className="btn" onClick={() => setAddModalOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={addingServer || (authMode === 'api_key' && !selectedEmbyUserId)}
              >
                <CheckCircle2 size={16} />
                <span>{addingServer ? '正在连接...' : '验证并添加'}</span>
              </button>
            </div>
          </div>
        </form>
      </ModalDialog>

      {/* Modal: Edit Emby Server + Manage Libraries */}
      <ModalDialog
        open={Boolean(editingServer)}
        title={editingServer ? `编辑服务器 · ${editingServer.name}` : '编辑服务器'}
        subtitle="修改连接信息、凭据，或开关该服务器下各个媒体库的同步与显示"
        maxWidth={720}
        onClose={() => setEditingServerId(null)}
      >
        {editingServer && (
          <div className="form-stack" style={{ gap: '1.25rem' }}>
            <form onSubmit={handleSaveEditServer} className="form-stack">
              <div className="stats-two-col">
                <div className="field">
                  <label htmlFor="edit-emby-alias">服务器备注名 *</label>
                  <input
                    id="edit-emby-alias"
                    type="text"
                    className="input"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                  />
                </div>

                <div className="field">
                  <label htmlFor="edit-emby-url">Emby 服务器地址 *</label>
                  <div className="protocol-input-row">
                    <select
                      aria-label="协议类型"
                      className="select protocol-select"
                      value={editProtocol}
                      onChange={(e) => setEditProtocol(e.target.value as 'http://' | 'https://')}
                    >
                      <option value="http://">http://</option>
                      <option value="https://">https://</option>
                    </select>
                    <input
                      id="edit-emby-url"
                      type="text"
                      className="input"
                      required
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editHost}
                      onChange={(e) => handleHostChange(e.target.value, setEditProtocol, setEditHost)}
                    />
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={editEnabled}
                    onChange={(e) => setEditEnabled(e.target.checked)}
                  />
                  <span>启用定时轮询同步</span>
                </label>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={editChangeCreds}
                    onChange={(e) => setEditChangeCreds(e.target.checked)}
                  />
                  <span>重新修改认证方式 / 密码 / API Key</span>
                </label>
              </div>

              {editChangeCreds && (
                <div className="server-card form-stack">
                  <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
                    <label className="checkbox-row">
                      <input
                        type="radio"
                        name="editEmbyAuthMode"
                        checked={editAuthMode === 'user_token'}
                        onChange={() => setEditAuthMode('user_token')}
                      />
                      <span>账号密码</span>
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="radio"
                        name="editEmbyAuthMode"
                        checked={editAuthMode === 'api_key'}
                        onChange={() => setEditAuthMode('api_key')}
                      />
                      <span>EMBY API KEY</span>
                    </label>
                  </div>

                  {editAuthMode === 'user_token' ? (
                    <div className="stats-two-col">
                      <div className="field">
                        <label htmlFor="edit-emby-user">Emby 用户名 *</label>
                        <input
                          id="edit-emby-user"
                          type="text"
                          className="input"
                          required
                          value={editUsername}
                          onChange={(e) => setEditUsername(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="edit-emby-pass">Emby 密码（无密码可留空）</label>
                        <div className="input-row">
                          <input
                            id="edit-emby-pass"
                            type={showEditPass ? 'text' : 'password'}
                            className="input"
                            value={editPassword}
                            onChange={(e) => setEditPassword(e.target.value)}
                            placeholder="输入新密码以重新换取 Token"
                          />
                          <button
                            type="button"
                            className="btn btn-icon"
                            aria-label={showEditPass ? '隐藏密码' : '显示密码'}
                            onClick={() => setShowEditPass((v) => !v)}
                          >
                            {showEditPass ? <EyeOff size={16} /> : <Eye size={16} />}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="form-stack">
                      <div className="field">
                        <label htmlFor="edit-emby-apikey">EMBY API KEY *</label>
                        <div className="input-row">
                          <input
                            id="edit-emby-apikey"
                            type="password"
                            className="input"
                            required
                            value={editApiKey}
                            onChange={(e) => setEditApiKey(e.target.value)}
                            placeholder="填写新的 API Key"
                          />
                          <button
                            type="button"
                            className="btn"
                            disabled={editProbing || !editHost || !editApiKey}
                            onClick={() => void handleEditProbeApiKey()}
                          >
                            {editProbing ? '读取中...' : '读取用户列表'}
                          </button>
                        </div>
                      </div>

                      {editProbedUsers.length > 0 && (
                        <div className="field">
                          <label htmlFor="edit-emby-target-user">选择 Emby 用户 *</label>
                          <select
                            id="edit-emby-target-user"
                            className="select"
                            value={editSelectedEmbyUserId}
                            onChange={(e) => setEditSelectedEmbyUserId(e.target.value)}
                          >
                            {editProbedUsers.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="action-row">
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={savingEdit || (editChangeCreds && editAuthMode === 'api_key' && !editApiKey)}
                >
                  {savingEdit ? '保存中...' : '保存服务器配置'}
                </button>
                <InlineFeedback msg={editServerMsg} />
              </div>
            </form>

            <hr style={{ border: 'none', borderBlockStart: '1px solid var(--border)', margin: 0 }} />

            <div className="form-stack" style={{ gap: '0.65rem' }}>
              <div className="section-header" style={{ marginBlockEnd: 0 }}>
                <strong style={{ fontSize: '0.94rem' }}>媒体库同步与显示开关</strong>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    setEditServerMsg(null);
                    try {
                      await api.refreshLibraries(editingServer.id);
                      await loadServers();
                      onDataChanged();
                      setEditServerMsg({ type: 'info', text: '已刷新媒体库列表。' });
                    } catch (err) {
                      setEditServerMsg({
                        type: 'error',
                        text: err instanceof Error ? err.message : '刷新媒体库失败',
                      });
                    }
                  }}
                >
                  <RefreshCw size={14} /> 刷新媒体库
                </button>
              </div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                「后台同步」决定是否拉取该库；「在页面显示」控制是否在概览、观影历史和统计中展示（关闭不会删除已有历史）。
              </div>
              {editingServer.libraries.length === 0 ? (
                <div className="muted">暂无媒体库，请点击「刷新媒体库」。</div>
              ) : (
                <div className="lib-table">
                  {editingServer.libraries.map((lib) => (
                    <div key={lib.id} className="lib-row">
                      <div>
                        <strong style={{ fontSize: '0.88rem' }}>{lib.name}</strong>
                        <span className="muted" style={{ marginInlineStart: '0.4rem', fontSize: '0.78rem' }}>
                          ({lib.collectionType})
                        </span>
                      </div>
                      <div className="lib-toggles">
                        <label className="checkbox-row" style={{ fontSize: '0.84rem' }}>
                          <input
                            type="checkbox"
                            checked={lib.syncEnabled}
                            onChange={(e) =>
                              void handleToggleLibrary(editingServer.id, lib, {
                                syncEnabled: e.target.checked,
                              })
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
                              void handleToggleLibrary(editingServer.id, lib, {
                                isVisible: e.target.checked,
                              })
                            }
                          />
                          <span>在页面显示</span>
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </ModalDialog>

      {/* Modal: Admin OIDC Config */}
      {user.isAdmin && adminSettings && (
        <ModalDialog
          open={oidcModalOpen}
          title="配置 Authentik / Google OIDC 登录"
          subtitle="保存后立即生效，无需重启容器"
          maxWidth={740}
          onClose={() => setOidcModalOpen(false)}
        >
          <form onSubmit={handleSaveOidc} className="form-stack" style={{ gap: '1.15rem' }}>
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

            <div className="action-row" style={{ justifyContent: 'space-between' }}>
              <InlineFeedback msg={oidcModalMsg} />
              <div style={{ display: 'flex', gap: '0.5rem', marginInlineStart: 'auto' }}>
                <button type="button" className="btn" onClick={() => setOidcModalOpen(false)}>
                  取消
                </button>
                <button type="submit" className="btn btn-primary" disabled={savingOidc}>
                  {savingOidc ? '保存中...' : '保存配置'}
                </button>
              </div>
            </div>
          </form>
        </ModalDialog>
      )}

      {/* Confirm: Remove Emby Server */}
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

      {/* Confirm: Clear Image Cache */}
      <ConfirmDialog
        open={clearCacheConfirmOpen}
        title="立即清空全部图片缓存？"
        description="确定删除本地已缓存的全部海报与剧照文件吗？不会影响任何观影记录，后续浏览页面时会按需重新从 Emby 拉取。"
        confirmLabel="确认清空"
        destructive
        onConfirm={() => void handleConfirmClearImageCache()}
        onClose={() => setClearCacheConfirmOpen(false)}
      />

      {/* Confirm: Unlink OIDC Identity */}
      <ConfirmDialog
        open={Boolean(unlinkTarget)}
        title={`解绑 ${unlinkTarget?.name || ''} 登录方式？`}
        description={
          unlinkTarget
            ? `确定解绑 ${unlinkTarget.name} 吗？解绑后，使用该方式登录将不再直接进入当前账号（你仍可通过其余已绑定的登录方式进入）。`
            : ''
        }
        confirmLabel="确认解绑"
        destructive
        onConfirm={() => void handleConfirmUnlinkIdentity()}
        onClose={() => setUnlinkTarget(null)}
      />

      {/* Confirm: Delete User + All User Records */}
      <ConfirmDialog
        open={Boolean(deleteUserTarget)}
        title="彻底删除该用户？"
        description={
          deleteUserTarget
            ? `确定删除用户「${deleteUserTarget.displayName} (@${deleteUserTarget.username})」吗？该账号绑定的所有 Emby 服务器配置、媒体库设置、全部观影历史与登录会话都会一并永久清除，无法恢复。`
            : ''
        }
        confirmLabel="确认彻底删除"
        destructive
        onConfirm={() => void handleConfirmDeleteUser()}
        onClose={() => setDeleteUserTarget(null)}
      />
    </div>
  );
}
