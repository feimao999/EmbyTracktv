import { FormEvent, useState } from 'react';
import { Eye, EyeOff, Film, KeyRound, ShieldCheck } from 'lucide-react';
import { api, AuthProvidersInfo, UserProfile } from '../api';

interface LoginPageProps {
  providers: AuthProvidersInfo;
  initialError?: string | null;
  onAuthenticated: (user: UserProfile) => void;
}

export function LoginPage({ providers, initialError, onAuthenticated }: LoginPageProps) {
  const [mode, setMode] = useState<'login' | 'register'>(!providers.hasUsers ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(initialError || null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res =
        mode === 'register'
          ? await api.register(username, password, displayName || undefined)
          : await api.login(username, password);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', marginBlockEnd: '0.4rem' }}>
          <span className="brand-mark" aria-hidden="true">
            <Film size={16} />
          </span>
          <h1 style={{ margin: 0, fontSize: '1.35rem' }}>EmbyLog</h1>
        </div>
        <p className="muted" style={{ margin: '0 0 1.2rem' }}>
          自动聚合多台 Emby 服务器的每日观影记录与追更仪表盘
        </p>

        {error && (
          <div className="alert alert-error" role="alert" style={{ marginBlockEnd: '1rem' }}>
            {error}
          </div>
        )}

        {providers.oidcProviders.length > 0 && (
          <div className="form-stack">
            {providers.oidcProviders.map((p) => (
              <a
                key={p.id}
                href={`/api/auth/oidc/${p.id}/start`}
                className="btn btn-primary"
                style={{ textDecoration: 'none', inlineSize: '100%' }}
              >
                <ShieldCheck size={17} />
                <span>使用 {p.name} 登录（首次自动注册）</span>
              </a>
            ))}
          </div>
        )}

        {providers.oidcProviders.length > 0 && providers.localAuthEnabled && (
          <div className="divider">或使用本地账号</div>
        )}

        {providers.localAuthEnabled && (
          <form onSubmit={handleSubmit} className="form-stack" aria-label="本地账号认证">
            {!providers.hasUsers && (
              <div className="alert alert-info">
                首次启动：创建第一个账号将自动成为管理员，登录后台后可随时关闭本地登录并仅保留 Authentik / Google。
              </div>
            )}

            <div className="field">
              <label htmlFor="auth-username">用户名</label>
              <input
                id="auth-username"
                name="username"
                type="text"
                className="input"
                required
                autoComplete="username"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如 richard"
              />
            </div>

            {mode === 'register' && (
              <div className="field">
                <label htmlFor="auth-displayname">昵称（可选）</label>
                <input
                  id="auth-displayname"
                  name="displayName"
                  type="text"
                  className="input"
                  autoComplete="nickname"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="页面右上角显示的昵称"
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="auth-password">密码</label>
              <div className="input-row">
                <input
                  id="auth-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  className="input"
                  required
                  minLength={6}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="至少 6 位"
                />
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-pressed={showPassword}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>

            <button type="submit" className="btn btn-primary" disabled={submitting}>
              <KeyRound size={16} />
              <span>
                {submitting
                  ? '提交中...'
                  : mode === 'register'
                    ? !providers.hasUsers
                      ? '创建管理员账号'
                      : '注册账号'
                    : '登录'}
              </span>
            </button>

            {providers.hasUsers && providers.localRegisterEnabled && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setError(null);
                  setMode((m) => (m === 'login' ? 'register' : 'login'));
                }}
              >
                {mode === 'login' ? '还没有账号？注册本地账号' : '已有账号？返回登录'}
              </button>
            )}
          </form>
        )}

        {!providers.localAuthEnabled && providers.oidcProviders.length === 0 && (
          <div className="alert alert-error">
            当前既未配置 OIDC 也关闭了本地登录，请检查 Docker 环境变量配置。
          </div>
        )}
      </div>
    </div>
  );
}
