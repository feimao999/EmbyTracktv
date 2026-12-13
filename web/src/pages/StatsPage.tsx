import { useCallback, useEffect, useState } from 'react';
import {
  Award,
  BarChart3,
  Calendar,
  Clock,
  Film,
  Flame,
  History,
  Repeat,
  Sun,
  TrendingUp,
  Tv,
  Zap,
} from 'lucide-react';
import { api, formatDuration, StatsResponse } from '../api';

interface StatsPageProps {
  refreshSignal: number;
}

export function StatsPage({ refreshSignal }: StatsPageProps) {
  const [year, setYear] = useState('all');
  const [showRankMode, setShowRankMode] = useState<'episodes' | 'minutes'>('episodes');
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
  const maxWeekdayCount = Math.max(1, ...data.weekdays.map((w) => w.count));
  const maxHourCount = Math.max(1, ...data.hours.map((h) => h.count));
  const maxDecadeCount = Math.max(1, ...data.decades.map((d) => d.count));

  const rankedShows =
    showRankMode === 'minutes' ? data.topShowsByMinutes || data.topShows : data.topShowsByEpisodes || data.topShows;

  const { highlights } = data;
  const streakRange =
    highlights.longestStreak.startDate && highlights.longestStreak.endDate
      ? highlights.longestStreak.startDate === highlights.longestStreak.endDate
        ? highlights.longestStreak.startDate
        : `${highlights.longestStreak.startDate} ~ ${highlights.longestStreak.endDate}`
      : '暂无记录';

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

      {/* Core KPIs */}
      <section className="kpi-grid" aria-label="核心统计">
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

      {/* Personal Highlights & Records */}
      <section className="section" aria-label="个人观影纪录">
        <div className="section-header" style={{ marginBlockEnd: '0.65rem' }}>
          <h2 className="section-title">
            <Award size={18} /> 个人观影纪录
          </h2>
        </div>
        <div className="highlight-grid">
          <div className="highlight-card">
            <span className="kpi-label">
              <Flame size={14} /> 最长连续观影
            </span>
            <span className="highlight-value">{highlights.longestStreak.days} 天</span>
            <span className="kpi-sub">{streakRange}</span>
          </div>

          <div className="highlight-card">
            <span className="kpi-label">
              <Zap size={14} /> 最肝的一天
            </span>
            <span className="highlight-value">
              {highlights.bingeDay ? `${highlights.bingeDay.count} 项` : '暂无'}
            </span>
            <span className="kpi-sub">
              {highlights.bingeDay
                ? `${highlights.bingeDay.date} · ${formatDuration(highlights.bingeDay.minutes)}`
                : '尚无带日期的观影记录'}
            </span>
          </div>

          <div className="highlight-card">
            <span className="kpi-label">
              <TrendingUp size={14} /> 活跃日均
            </span>
            <span className="highlight-value">{highlights.avgItemsPerActiveDay} 项/天</span>
            <span className="kpi-sub">
              有看片的日子平均 {formatDuration(highlights.avgMinutesPerActiveDay)}
            </span>
          </div>

          <div className="highlight-card">
            <span className="kpi-label">
              <Repeat size={14} /> 二刷累计
            </span>
            <span className="highlight-value">{highlights.rewatchCount} 次</span>
            <span className="kpi-sub">当前连续观影 {highlights.currentStreak} 天</span>
          </div>
        </div>
      </section>

      {/* Weekday & 24-hour Viewing Habits */}
      <div className="stats-two-col section">
        <section className="card">
          <div className="section-header" style={{ marginBlockEnd: '0.85rem' }}>
            <h2 className="section-title">
              <Calendar size={18} /> 星期观影习惯
            </h2>
          </div>
          {data.totals.activeDays === 0 ? (
            <p className="muted">暂无带日期的观影数据</p>
          ) : (
            <div className="vbar-chart" role="list" aria-label="星期分布">
              {data.weekdays.map((w) => {
                const pct = w.count > 0 ? Math.max(8, Math.round((w.count / maxWeekdayCount) * 100)) : 0;
                return (
                  <div
                    key={w.label}
                    className="vbar-col"
                    role="listitem"
                    title={`${w.label}：${w.count} 项 · ${formatDuration(w.minutes)}`}
                  >
                    <span className="vbar-val">{w.count > 0 ? w.count : ''}</span>
                    <div className="vbar-track">
                      <div className="vbar-fill" style={{ blockSize: `${pct}%` }} />
                    </div>
                    <span className="vbar-label">{w.label.replace('周', '')}</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="card">
          <div className="section-header" style={{ marginBlockEnd: '0.85rem' }}>
            <h2 className="section-title">
              <Sun size={18} /> 24 小时观影时段
            </h2>
            {data.peakHourRange && (
              <span className="tag tag-accent">黄金时段 {data.peakHourRange}</span>
            )}
          </div>
          {data.totals.activeDays === 0 ? (
            <p className="muted">暂无带时间的观影数据</p>
          ) : (
            <div className="vbar-chart vbar-chart-24" role="list" aria-label="24 小时分布">
              {data.hours.map((h) => {
                const pct = h.count > 0 ? Math.max(8, Math.round((h.count / maxHourCount) * 100)) : 0;
                const showTick = h.hour % 4 === 0 || h.hour === 23;
                return (
                  <div
                    key={h.hour}
                    className="vbar-col"
                    role="listitem"
                    title={`${String(h.hour).padStart(2, '0')}:00–${String(h.hour).padStart(2, '0')}:59：${h.count} 项 · ${formatDuration(h.minutes)}`}
                  >
                    <div className="vbar-track">
                      <div className="vbar-fill" style={{ blockSize: `${pct}%` }} />
                    </div>
                    <span className="vbar-label">{showTick ? `${h.hour}h` : ''}</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Monthly Trend & Release Decades */}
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
            <History size={18} /> 作品发行年代分布
          </h2>
          {data.decades.length === 0 ? (
            <p className="muted">暂无发行年份数据</p>
          ) : (
            <div className="bar-list">
              {data.decades.map((d) => (
                <div key={d.label} className="bar-row">
                  <div className="bar-row-top">
                    <strong>{d.label}</strong>
                    <span className="muted">
                      {d.count} 项 · {formatDuration(d.minutes)}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{ inlineSize: `${Math.max(5, (d.count / maxDecadeCount) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Top 10 Shows with Episodes / Minutes toggle */}
      <section className="card">
        <div className="section-header" style={{ marginBlockEnd: '0.9rem' }}>
          <h2 className="section-title">
            <Tv size={18} /> 常看剧集 Top 10
          </h2>
          <div className="segment-pills" role="group" aria-label="剧集排行排序方式">
            <button
              type="button"
              className="segment-pill"
              aria-pressed={showRankMode === 'episodes'}
              onClick={() => setShowRankMode('episodes')}
            >
              按集数
            </button>
            <button
              type="button"
              className="segment-pill"
              aria-pressed={showRankMode === 'minutes'}
              onClick={() => setShowRankMode('minutes')}
            >
              按时长
            </button>
          </div>
        </div>

        {rankedShows.length === 0 ? (
          <p className="muted">暂无剧集统计</p>
        ) : (
          <div className="top-shows-grid">
            {rankedShows.map((show, idx) => (
              <div key={`${show.seriesTitle}-${idx}`} className="timeline-item" style={{ padding: '0.55rem 0.7rem' }}>
                <span className="rank-num">{idx + 1}</span>
                <div className="timeline-thumb" style={{ inlineSize: 38 }}>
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
    </div>
  );
}
