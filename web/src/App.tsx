import { useCallback, useEffect, useState } from 'react';
import {
  AdminSettings,
  api,
  AuthProvidersInfo,
  DashboardData,
  UserProfile,
} from './api';
import { Layout, NavTab } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { HomePage } from './pages/HomePage';
import { HistoryPage } from './pages/HistoryPage';
import { StatsPage } from './pages/StatsPage';
import { SettingsPage } from './pages/SettingsPage';

export function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [adminSettings, setAdminSettings] = useState<AdminSettings | undefined>();
  const [providers, setProviders] = useState<AuthProvidersInfo | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [tab, setTab] = useState<NavTab>('home');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const loadDashboard = useCallback(async () => {
    setLoadingDashboard(true);
    try {
      const data = await api.getDashboard();
      setDashboard(data);
    } finally {
      setLoadingDashboard(false);
    }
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
      }
      if (meRes.status === 'fulfilled') {
        setUser(meRes.value.user);
        setAdminSettings(meRes.value.adminSettings);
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
    setSyncing(true);
    try {
      await api.syncAll();
      setRefreshSignal((n) => n + 1);
    } finally {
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
    return <div className="auth-page muted">正在启动 EmbyLog...</div>;
  }

  if (!user) {
    return (
      <LoginPage
        providers={
          providers || {
            hasUsers: false,
            localAuthEnabled: true,
            localRegisterEnabled: true,
            oidcProviders: [],
          }
        }
        initialError={authError}
        onAuthenticated={async (loggedInUser) => {
          setUser(loggedInUser);
          const me = await api.getMe().catch(() => null);
          if (me) {
            setUser(me.user);
            setAdminSettings(me.adminSettings);
          }
          setTab('home');
        }}
      />
    );
  }

  return (
    <Layout
      user={user}
      activeTab={tab}
      onSelectTab={setTab}
      syncing={syncing}
      onSyncAll={() => void handleSyncAll()}
    >
      {tab === 'home' && (
        <HomePage
          data={dashboard}
          loading={loadingDashboard}
          onRefresh={() => setRefreshSignal((n) => n + 1)}
          onGoSettings={() => setTab('settings')}
          onGoHistory={() => setTab('history')}
        />
      )}

      {tab === 'history' && (
        <HistoryPage
          refreshSignal={refreshSignal}
          onLibraryChanged={() => setRefreshSignal((n) => n + 1)}
        />
      )}

      {tab === 'stats' && (
        <StatsPage
          refreshSignal={refreshSignal}
          onLibraryChanged={() => setRefreshSignal((n) => n + 1)}
        />
      )}

      {tab === 'settings' && (
        <SettingsPage
          user={user}
          adminSettings={adminSettings}
          onUserUpdated={setUser}
          onAdminUpdated={setAdminSettings}
          onDataChanged={() => setRefreshSignal((n) => n + 1)}
          onLogout={() => void handleLogout()}
        />
      )}
    </Layout>
  );
}
