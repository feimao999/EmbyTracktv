import { useCallback, useEffect, useState } from 'react';
import { BarChart3, Calendar, Clock, Film, Server, Tv } from 'lucide-react';
import { api, formatDuration, StatsResponse } from '../api';
import { Heatmap } from '../components/Heatmap';
import { LibraryFilterBar } from '../components/LibraryFilterBar';

interface StatsPageProps {
  refreshSignal: number;
  onLibraryChanged: () => void;
}

export function StatsPage({ refreshSignal, onLibraryChanged }: StatsPageProps) {
  const [year, setYear] = useState('all');
  const [data, setData] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getStats(year);
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    void load();
  }, [load, refreshSignal]);

  if (loading && !data) {
    return <div className="empty-state">正在计算统计数据...</div>;
  }
  if (!data) {
    return <div className="empty-state">暂无统计数据</div>;
  }

  const maxMonthMins = Math.max(1, ...data.monthly.map((m) => m.minutes));
  const maxGenreMins = Math.max(1, ...data.genres.map((g) => g.minutes));
  const maxServerCount = Math.max(1, ...data.servers.map((s) => s.count));

  return (
    <div>
      <div className="section-header">
        <h1 style={{ margin: 0, fontSize: '1.25rem' }}>观影统计</h1>
        <select
          aria-label="选择统计年份"
          className="select"
          style={{ inlineSize: 'auto', minInlineSize: '130px' }}
          value={year}
          onChange={(e) => setYear(e.target.value)}
        >
          <option value="all">全部年份</option>
          {data.availableYears.map((y) => (
            <option key={y} value={y}>
              {y} 年
            </option>
          ))}
        </select>
      </div>

      <LibraryFilterBar
        libraries={data.libraries}
        onChanged={() => {
          onLibraryChanged();
          void load();
        }}
      />

      <section className="kpi-grid">
        <div className="kpi-card">
          <span className="kpi-label">
            <Clock size={14} /> 总观影时长
          </span>
          <span className="kpi-value">{formatDuration(data.totals.totalMinutes)}</span>
          <span className="kpi-sub">电影 + 剧集总片长累计</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">
            <Film size={14} /> 电影观看
          </span>
          <span className="kpi-value">{data.totals.movieCount} 次</span>
          <span className="kpi-sub">{data.totals.uniqueMovies} 部不同电影</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">
            <Tv size={14} /> 剧集观看
          </span>
          <span className="kpi-value">{data.totals.episodeCount} 集</span>
          <span className="kpi-sub">{data.totals.uniqueShows} 部不同剧集</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">
            <Calendar size={14} /> 活跃天数
          </span>
          <span className="kpi-value">{data.totals.activeDays} 天</span>
          <span className="kpi-sub">共 {data.totals.totalWatches} 条观影记录</span>
        </div>
      </section>

      <section className="section card">
        <div className="section-header">
          <h2 className="section-title">
            <Calendar size={18} /> {year === 'all' ? '近 365 天' : `${year} 年`}观影热力图
          </h2>
        </div>
        <Heatmap points={data.heatmap} year={year} />
      </section>

      <div className="stats-two-col section">
        <section className="card">
          <h2 className="section-title" style={{ marginBlockEnd: '0.9rem' }}>
            <BarChart3 size={18} /> 月度观影时长（近 12 个月）
          </h2>
          {data.monthly.length === 0 ? (
            <p className="muted">暂无按月统计数据</p>
          ) : (
            <div className="bar-list">
              {data.monthly.map((m) => (
                <div key={m.month} className="bar-row">
                  <div className="bar-row-top">
                    <span>{m.month}</span>
                    <span className="muted">
                      {m.watches} 项（电影 {m.movies} / 剧集 {m.episodes}）· {formatDuration(m.minutes)}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{ inlineSize: `${Math.max(4, (m.minutes / maxMonthMins) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card">
          <h2 className="section-title" style={{ marginBlockEnd: '0.9rem' }}>
            <Film size={18} /> 常看类型分布
          </h2>
          {data.genres.length === 0 ? (
            <p className="muted">暂无类型标签数据</p>
          ) : (
            <div className="bar-list">
              {data.genres.map((g) => (
                <div key={g.name} className="bar-row">
                  <div className="bar-row-top">
                    <span>{g.name}</span>
                    <span className="muted">
                      {g.count} 项 · {formatDuration(g.minutes)}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{ inlineSize: `${Math.max(4, (g.minutes / maxGenreMins) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="stats-two-col">
        <section className="card">
          <h2 className="section-title" style={{ marginBlockEnd: '0.9rem' }}>
            <Tv size={18} /> 看过最多集数的剧集 Top 10
          </h2>
          {data.topShows.length === 0 ? (
            <p className="muted">暂无剧集统计</p>
          ) : (
            <div className="timeline-list">
              {data.topShows.map((show, idx) => (
                <div key={`${show.seriesTitle}-${idx}`} className="timeline-item" style={{ padding: '0.5rem 0.65rem' }}>
                  <div className="timeline-thumb" style={{ inlineSize: 34 }}>
                    {show.posterUrl ? <img src={show.posterUrl} alt="" loading="lazy" /> : <Tv size={15} />}
                  </div>
                  <div className="timeline-info">
                    <div className="timeline-title" style={{ fontSize: '0.9rem' }}>
                      {show.seriesTitle}
                    </div>
                    <div className="timeline-meta">
                      <span>{show.episodes} 集</span>
                      <span>· {formatDuration(show.minutes)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card">
          <h2 className="section-title" style={{ marginBlockEnd: '0.9rem' }}>
            <Server size={18} /> 多台 Emby 来源统计
          </h2>
          {data.servers.length === 0 ? (
            <p className="muted">暂无服务器统计</p>
          ) : (
            <div className="bar-list">
              {data.servers.map((s) => (
                <div key={s.name} className="bar-row">
                  <div className="bar-row-top">
                    <span>{s.name}</span>
                    <span className="muted">
                      {s.count} 项 · {formatDuration(s.minutes)}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{ inlineSize: `${Math.max(4, (s.count / maxServerCount) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
