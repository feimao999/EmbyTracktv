import { ReactNode } from 'react';
import { BarChart3, Clock, ExternalLink, Film, Home, RefreshCw, Settings } from 'lucide-react';
import { UserProfile } from '../api';

export type NavTab = 'home' | 'history' | 'stats' | 'settings';

interface LayoutProps {
  user: UserProfile;
  version: string;
  repoUrl: string;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  syncing: boolean;
  onSyncAll: () => void;
  children: ReactNode;
}

const NAV_ITEMS: Array<{ id: NavTab; path: string; label: string; icon: typeof Home }> = [
  { id: 'home', path: '/', label: '概览', icon: Home },
  { id: 'history', path: '/history', label: '观影历史', icon: Clock },
  { id: 'stats', path: '/stats', label: '统计', icon: BarChart3 },
  { id: 'settings', path: '/settings', label: '设置', icon: Settings },
];

export function Layout({
  user,
  version,
  repoUrl,
  activeTab,
  onSelectTab,
  syncing,
  onSyncAll,
  children,
}: LayoutProps) {
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <a
            href="/"
            className="brand"
            onClick={(e) => {
              e.preventDefault();
              onSelectTab('home');
            }}
          >
            <span className="brand-mark" aria-hidden="true">
              <Film size={16} />
            </span>
            <span>EmbyTracktv</span>
          </a>

          <a
            href={`${repoUrl}/releases`}
            target="_blank"
            rel="noopener noreferrer"
            className="version-pill"
            title="前往 GitHub 查看版本与更新日志"
          >
            <span>v{version}</span>
            <ExternalLink size={11} />
          </a>

          <nav className="desktop-nav" aria-label="主导航">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <a
                  key={item.id}
                  href={item.path}
                  className="nav-btn"
                  aria-current={activeTab === item.id ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    onSelectTab(item.id);
                  }}
                >
                  <Icon size={16} />
                  <span>{item.label}</span>
                </a>
              );
            })}
          </nav>

          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={syncing}
              onClick={onSyncAll}
              title="后台异步同步所有已启用的 Emby 服务器（不会卡住页面）"
            >
              <RefreshCw size={15} className={syncing ? 'spin' : undefined} />
              <span>{syncing ? '后台同步中...' : '立即同步'}</span>
            </button>

            <div className="user-pill hide-mobile" title={user.email || user.username}>
              <span className="avatar-circle" aria-hidden="true">
                {user.avatarUrl ? (
                  <img src={user.avatarUrl} alt="" />
                ) : (
                  (user.displayName || user.username).slice(0, 1).toUpperCase()
                )}
              </span>
              <span>{user.displayName}</span>
            </div>
          </div>
        </div>
      </header>

      <main className="main-content">{children}</main>

      <nav className="mobile-bottom-nav" aria-label="底部导航">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <a
              key={item.id}
              href={item.path}
              className="mobile-tab"
              aria-current={activeTab === item.id ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                onSelectTab(item.id);
              }}
            >
              <Icon size={19} />
              <span>{item.label}</span>
            </a>
          );
        })}
      </nav>
    </div>
  );
}
