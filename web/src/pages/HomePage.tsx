import { Calendar, Clock, Film, Flame, PlayCircle, Plus, Sparkles, Tv } from 'lucide-react';
import {
  DashboardData,
  formatDateTime,
  formatDuration,
  formatEpisodeCode,
  formatTimeShort,
} from '../api';
import { Heatmap } from '../components/Heatmap';
import { LibraryFilterBar } from '../components/LibraryFilterBar';

interface HomePageProps {
  data: DashboardData | null;
  loading: boolean;
  onRefresh: () => void;
  onGoSettings: () => void;
  onGoHistory: () => void;
}

export function HomePage({
  data,
  loading,
  onRefresh,
  onGoSettings,
  onGoHistory,
}: HomePageProps) {
  if (loading && !data) {
    return <div className="empty-state">正在加载观影数据...</div>;
  }

  if (!data) {
    return <div className="empty-state">无法加载数据，请刷新重试。</div>;
  }

  const hasServers = data.servers.length > 0;

  return (
    <div>
      {!hasServers && (
        <section className="card section" style={{ textAlign: 'center', paddingBlock: '2rem' }}>
          <h2 style={{ margin: '0 0 0.5rem' }}>欢迎使用 EmbyTracktv</h2>
          <p className="muted" style={{ maxInlineSize: '520px', margin: '0 auto 1.15rem' }}>
            还没有绑定 Emby 服务器。添加你的本地 Emby 或第二台外部 Emby 后，系统将按计划自动轮询同步你的观影历史和追更进度。
          </p>
          <button type="button" className="btn btn-primary" onClick={onGoSettings}>
            <Plus size={16} />
            <span>添加第一台 Emby 服务器</span>
          </button>
        </section>
      )}

      <LibraryFilterBar libraries={data.libraries} onChanged={onRefresh} />

      <section className="kpi-grid" aria-label="核心观影统计">
        <div className="kpi-card">
          <span className="kpi-label">
            <Clock size={14} /> 累计观影时长
          </span>
          <span className="kpi-value">{formatDuration(data.summary.totalMinutes)}</span>
          <span className="kpi-sub">共 {data.summary.totalWatches} 次观看记录</span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">
            <Film size={14} /> 电影
          </span>
          <span className="kpi-value">{data.summary.movieCount}</span>
          <span className="kpi-sub">含二刷累计次数</span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">
            <Tv size={14} /> 剧集
          </span>
          <span className="kpi-value">{data.summary.episodeCount} 集</span>
          <span className="kpi-sub">跨越 {data.summary.uniqueShowsCount} 部剧集</span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">
            <Flame size={14} /> 近一年活跃
          </span>
          <span className="kpi-value">{data.summary.activeDays365} 天</span>
          <span className="kpi-sub">当前连续观影 {data.summary.currentStreakDays} 天</span>
        </div>
      </section>

      <section className="section">
        <div className="section-header">
          <h2 className="section-title">
            <PlayCircle size={18} /> 正在追更与继续观看
          </h2>
          <span className="muted">按最近观看倒序 · 已跨多台 Emby 自动去重</span>
        </div>

        {data.upNext.length === 0 ? (
          <div className="card empty-state">
            <span>暂无待续播或追更下一集</span>
            {hasServers && (
              <span style={{ fontSize: '0.82rem' }}>
                如刚添加服务器，请稍候片刻或点击右上角「立即同步」
              </span>
            )}
          </div>
        ) : (
          <div className="poster-grid">
            {data.upNext.map((item) => {
              const epCode = formatEpisodeCode(item.seasonNumber, item.episodeNumber);
              const mainTitle = item.mediaType === 'episode' ? item.seriesTitle || item.title : item.title;
              const subLine =
                item.mediaType === 'episode'
                  ? `${epCode} ${item.title}`
                  : item.year
                    ? `${item.year} · 电影`
                    : '电影';
              const badgeText =
                item.kind === 'resume'
                  ? item.progressPercent >= 1
                    ? `继续 ${Math.round(item.progressPercent)}%`
                    : epCode || '继续观看'
                  : epCode || '下一集';

              return (
                <article key={`${item.kind}-${item.id}`} className="media-card">
                  <div className="poster-box">
                    {item.posterUrl ? (
                      <img src={item.posterUrl} alt={mainTitle} loading="lazy" />
                    ) : (
                      <div className="poster-fallback">
                        {item.mediaType === 'movie' ? <Film size={24} /> : <Tv size={24} />}
                        <span>{mainTitle}</span>
                      </div>
                    )}
                    <span className="card-badge">{badgeText}</span>
                    {item.kind === 'resume' && item.progressPercent >= 1 && (
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{ inlineSize: `${Math.min(100, item.progressPercent)}%` }}
                        />
                      </div>
                    )}
                  </div>
                  <div className="media-card-body">
                    <span className="media-title" title={mainTitle}>
                      {mainTitle}
                    </span>
                    <span className="media-sub" title={subLine}>
                      {subLine}
                    </span>
                    <div className="media-meta-row">
                      <span>{item.serverName}</span>
                      {item.runtimeMinutes > 0 && <span>{item.runtimeMinutes}m</span>}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {data.latest && data.latest.length > 0 && (
        <section className="section">
          <div className="section-header">
            <h2 className="section-title">
              <Sparkles size={18} /> 最新入库
            </h2>
            <span className="muted">来自已显示的 Emby 媒体库</span>
          </div>

          <div className="poster-grid">
            {data.latest.map((item) => (
              <article key={`latest-${item.id}`} className="media-card">
                <div className="poster-box">
                  {item.posterUrl ? (
                    <img src={item.posterUrl} alt={item.title} loading="lazy" />
                  ) : (
                    <div className="poster-fallback">
                      {item.mediaType === 'movie' ? <Film size={24} /> : <Tv size={24} />}
                      <span>{item.title}</span>
                    </div>
                  )}
                  <span className="card-badge">
                    {item.mediaType === 'movie' ? '电影' : '剧集'}
                  </span>
                </div>
                <div className="media-card-body">
                  <span className="media-title" title={item.title}>
                    {item.title}
                  </span>
                  <span className="media-sub">
                    {item.year ? `${item.year} · ` : ''}
                    {item.libraryName}
                  </span>
                  <div className="media-meta-row">
                    <span>{item.serverName}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="section">
        <div className="section-header">
          <h2 className="section-title">
            <Calendar size={18} /> 近 365 天观影热力图
          </h2>
        </div>
        <div className="card">
          <Heatmap points={data.heatmap} year="all" />
        </div>
      </section>

      <section className="section">
        <div className="section-header">
          <h2 className="section-title">
            <Clock size={18} /> 最近观影记录
          </h2>
          <button type="button" className="btn btn-sm" onClick={onGoHistory}>
            查看全部历史
          </button>
        </div>

        {data.recentHistory.length === 0 ? (
          <div className="card empty-state">还没有记录到观影历史</div>
        ) : (
          <div className="timeline-list">
            {data.recentHistory.map((ev) => {
              const epCode = formatEpisodeCode(ev.seasonNumber, ev.episodeNumber);
              return (
                <article key={ev.id} className="timeline-item">
                  <div className="timeline-thumb">
                    {ev.posterUrl ? (
                      <img src={ev.posterUrl} alt="" loading="lazy" />
                    ) : ev.mediaType === 'movie' ? (
                      <Film size={18} />
                    ) : (
                      <Tv size={18} />
                    )}
                  </div>
                  <div className="timeline-info">
                    <div className="timeline-title-row">
                      <span className="timeline-title">
                        {ev.mediaType === 'episode' ? ev.seriesTitle || ev.title : ev.title}
                      </span>
                      {epCode && <span className="tag tag-accent">{epCode}</span>}
                      {ev.mediaType === 'episode' && ev.seriesTitle && (
                        <span className="muted" style={{ fontSize: '0.84rem' }}>
                          {ev.title}
                        </span>
                      )}
                      {ev.source === 'emby_rewatch' && <span className="tag">二刷</span>}
                    </div>
                    <div className="timeline-meta">
                      <span>
                        {ev.localDate} {formatTimeShort(ev.watchedAt)}
                      </span>
                      {ev.runtimeMinutes > 0 && <span>{ev.runtimeMinutes} 分钟</span>}
                      {ev.serverName && <span>{ev.serverName}</span>}
                      {ev.libraryName && <span>· {ev.libraryName}</span>}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {hasServers && (
        <section className="muted" style={{ fontSize: '0.8rem', display: 'flex', flexWrap: 'wrap', gap: '0.85rem' }}>
          {data.servers.map((s) => (
            <span key={s.id}>
              {s.name}：上次同步 {formatDateTime(s.lastSyncAt)}
              {s.lastSyncStatus === 'error' ? `（异常：${s.lastSyncError || '请检查连接'}）` : ''}
            </span>
          ))}
        </section>
      )}
    </div>
  );
}
