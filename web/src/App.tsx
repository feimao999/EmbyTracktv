import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdminSettings,
  api,
  AuthProvidersInfo,
  AvailableOidcProvider,
  DashboardData,
  setUnauthorizedHandler,
  UserProfile,
} from './api';
import { Layout, NavTab } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { HomePage } from './pages/HomePage';
import { HistoryPage } from './pages/HistoryPage';
import { StatsPage } from './pages/StatsPage';
import { SettingsPage } from './pages/SettingsPage';

const TAB_TO_PATH: Record<NavTab, string> = {
  home: '/',
  history: '/history',
  stats: '/stats',
  settings: '/settings',
};

function tabFromPathname(pathname: string): NavTab {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/history') return 'history';
  if (clean === '/stats') return 'stats';
  if (clean === '/settings') return 'settings';
  return 'home';
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [adminSettings, setAdminSettings] = useState<AdminSettings | undefined>();
  const [availableOidcProviders, setAvailableOidcProviders] = useState<AvailableOidcProvider[]>([]);
  const [providers, setProviders] = useState<AuthProvidersInfo | null>(null);
  const [version, setVersion] = useState('1.6.0');
  const [repoUrl, setRepoUrl] = useState('https://github.com/feimao999/EmbyTracktv');
  const [authError, setAuthError] = useState<string | null>(null);

  const [tab, setTab] = useState<NavTab>(() => tabFromPathname(window.location.pathname));
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const pollTimerRef = useRef<number | null>(null);

  const navigateTab = useCallback((next: NavTab) => {
    setTab(next);
    const targetPath = TAB_TO_PATH[next];
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setTab(tabFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const loadDashboard = useCallback(async () => {
    setLoadingDashboard(true);
    try {
      const data = await api.getDashboard();
      setDashboard(data);
    } finally {
      setLoadingDashboard(false);
    }
  }, []);

  const startSyncStatusPolling = useCallback(() => {
    if (pollTimerRef.current !== null) return;
    setSyncing(true);
    pollTimerRef.current = window.setInterval(async () => {
      try {
        const st = await api.getSyncStatus();
        if (!st.syncing) {
          if (pollTimerRef.current !== null) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          setSyncing(false);
          setRefreshSignal((n) => n + 1);
        }
      } catch {
        if (pollTimerRef.current !== null) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        setSyncing(false);
      }
    }, 1200);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setAdminSettings(undefined);
      setDashboard(null);
      void api.getProviders().then(setProviders).catch(() => undefined);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  const bootstrap = useCallback(async () => {
    const params = new URLSearchParams(window.location.search);
    const errParam = params.get('auth_error');
    if (errParam) {
      setAuthError(errParam);
      window.history.replaceState({}, '', window.location.pathname);
    }

    try {
      const [meRes, provRes] = await Promise.allSettled([api.getMe(), api.getProviders()]);
      if (provRes.status === 'fulfilled') {
        setProviders(provRes.value);
        if (provRes.value.version) setVersion(provRes.value.version);
        if (provRes.value.repoUrl) setRepoUrl(provRes.value.repoUrl);
      }
      if (meRes.status === 'fulfilled') {
        setUser(meRes.value.user);
        setAdminSettings(meRes.value.adminSettings);
        setAvailableOidcProviders(meRes.value.availableOidcProviders || []);
        if (meRes.value.version) setVersion(meRes.value.version);
        if (meRes.value.repoUrl) setRepoUrl(meRes.value.repoUrl);
      }
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (user) {
      void loadDashboard();
    }
  }, [user, loadDashboard, refreshSignal]);

  const handleSyncAll = async () => {
    try {
      await api.syncAll();
      startSyncStatusPolling();
    } catch {
      setSyncing(false);
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
    setDashboard(null);
    const prov = await api.getProviders().catch(() => null);
    if (prov) setProviders(prov);
  };

  if (booting) {
    return <div className="auth-page muted">正在启动 EmbyTracktv...</div>;
  }

  if (!user) {
    return (
      <LoginPage
        providers={
          providers || {
            version,
            repoUrl,
            hasUsers: false,
            localAuthEnabled: true,
            canRegisterAdmin: true,
            oidcProviders: [],
          }
        }
        initialError={authError}
        onAuthenticated={async (loggedInUser) => {
          const me = await api.getMe().catch(() => null);
          if (!me) {
            const prov = await api.getProviders().catch(() => null);
            if (prov) setProviders(prov);
            throw new Error('账号验证通过，但浏览器未保存登录 Cookie，请刷新或检查浏览器 Cookie / 反向代理设置。');
          }
          setAuthError(null);
          setUser(me.user || loggedInUser);
          setAdminSettings(me.adminSettings);
          setAvailableOidcProviders(me.availableOidcProviders || []);
          navigateTab('home');
        }}
      />
    );
  }

  return (
    <Layout
      user={user}
      version={version}
      repoUrl={repoUrl}
      activeTab={tab}
      onSelectTab={navigateTab}
      syncing={syncing}
      onSyncAll={() => void handleSyncAll()}
    >
      {tab === 'home' && (
        <HomePage
          data={dashboard}
          loading={loadingDashboard}
          onGoSettings={() => navigateTab('settings')}
          onGoHistory={() => navigateTab('history')}
        />
      )}

      {tab === 'history' && (
        <HistoryPage
          refreshSignal={refreshSignal}
          onDataChanged={() => setRefreshSignal((n) => n + 1)}
        />
      )}

      {tab === 'stats' && <StatsPage refreshSignal={refreshSignal} />}

      {tab === 'settings' && (
        <SettingsPage
          user={user}
          version={version}
          repoUrl={repoUrl}
          availableOidcProviders={availableOidcProviders}
          adminSettings={adminSettings}
          onUserUpdated={setUser}
          onAdminUpdated={(next) => {
            setAdminSettings(next);
            setAvailableOidcProviders([
              {
                id: 'authentik',
                name: next.authentik.name || 'Authentik',
                enabled: Boolean(
                  next.authentik.enabled &&
                    next.authentik.issuer &&
                    next.authentik.clientId &&
                    next.authentik.hasClientSecret,
                ),
              },
              {
                id: 'google',
                name: next.google.name || 'Google',
                enabled: Boolean(
                  next.google.enabled && next.google.clientId && next.google.hasClientSecret,
                ),
              },
            ]);
          }}
          onSyncStarted={startSyncStatusPolling}
          onDataChanged={() => setRefreshSignal((n) => n + 1)}
          onLogout={() => void handleLogout()}
        />
      )}
    </Layout>
  );
}
