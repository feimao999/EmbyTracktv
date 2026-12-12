import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Layers,
  Search,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import {
  api,
  formatDuration,
  formatEpisodeCn,
  formatTimeShort,
  HistoryResponse,
  WatchEventItem,
} from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { LibraryFilterBar } from '../components/LibraryFilterBar';

interface HistoryPageProps {
  refreshSignal: number;
  onLibraryChanged: () => void;
}

const WEEKDAY_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_FULL = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const MONTH_CN = [
  '一月', '二月', '三月', '四月', '五月', '六月',
  '七月', '八月', '九月', '十月', '十一月', '十二月',
];

function fmtLocalYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getMondayOfWeek(base: Date): Date {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const day = d.getDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function parseYmdHeader(ymd: string): { dayNum: string; weekday: string; monthLabel: string; badge: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const today = new Date();
  const todayMid = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const diffDays = Math.round((todayMid.getTime() - dt.getTime()) / 86_400_000);

  let badge = `${m}月${d}日`;
  if (diffDays === 0) badge = '今天';
  else if (diffDays === 1) badge = '昨天';
  else if (diffDays === 2) badge = '前天';
  else if (diffDays > 2 && diffDays <= 13) badge = `上${WEEKDAY_FULL[dt.getDay()]}`;

  return {
    dayNum: String(d),
    weekday: WEEKDAY_FULL[dt.getDay()],
    monthLabel: `${y !== today.getFullYear() ? `${y}年 ` : ''}${MONTH_CN[m - 1]}`,
    badge,
  };
}

export function HistoryPage({ refreshSignal, onLibraryChanged }: HistoryPageProps) {
  const [query, setQuery] = useState('');
  const [submittedQ, setSubmittedQ] = useState('');
  const [mediaType, setMediaType] = useState<'all' | 'episode' | 'movie'>('all');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [weekAnchor, setWeekAnchor] = useState<Date>(() => getMondayOfWeek(new Date()));
  const [includeUndated, setIncludeUndated] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<WatchEventItem | null>(null);

  const todayYmd = useMemo(() => fmtLocalYmd(new Date()), []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getHistory({
        q: submittedQ,
        type: mediaType,
        date: selectedDate || undefined,
        includeUndated,
        page,
      });
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [submittedQ, mediaType, selectedDate, includeUndated, page]);

  useEffect(() => {
    void load();
  }, [load, refreshSignal]);

  const calendarMap = useMemo(() => {
    const map = new Map<string, { count: number; minutes: number }>();
    for (const pt of data?.calendarCounts || []) {
      map.set(pt.date, { count: pt.count, minutes: pt.minutes });
    }
    return map;
  }, [data]);

  const weekDays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(weekAnchor);
      d.setDate(d.getDate() + i);
      const ymd = fmtLocalYmd(d);
      const info = calendarMap.get(ymd);
      return {
        ymd,
        dow: WEEKDAY_SHORT[d.getDay()],
        dayNum: d.getDate(),
        monthNum: `${d.getMonth() + 1}月`,
        count: info?.count ?? 0,
        minutes: info?.minutes ?? 0,
        isToday: ymd === todayYmd,
      };
    });
  }, [weekAnchor, calendarMap, todayYmd]);

  const grouped = useMemo(() => {
    const items = data?.items || [];
    const groups: Array<{ dateKey: string; items: WatchEventItem[]; totalMinutes: number }> = [];
    const map = new Map<string, { dateKey: string; items: WatchEventItem[]; totalMinutes: number }>();

    for (const item of items) {
      const key = item.localDate || '未记录日期（手动标记已看）';
      let g = map.get(key);
      if (!g) {
        g = { dateKey: key, items: [], totalMinutes: 0 };
        map.set(key, g);
        groups.push(g);
      }
      g.items.push(item);
      g.totalMinutes += item.runtimeMinutes || 0;
    }
    return groups;
  }, [data]);

  const shiftWeek = (deltaWeeks: number) => {
    setWeekAnchor((prev) => {
      const next = new Date(prev);
      next.setDate(next.getDate() + deltaWeeks * 7);
      return next;
    });
  };

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setSubmittedQ(query.trim());
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    await api.deleteHistory(deleteTarget.id);
    setDeleteTarget(null);
    await load();
    onLibraryChanged();
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <div>
      <div className="section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: '1.25rem' }}>观影历史</h1>

          <div className="segment-pills" role="group" aria-label="媒体类型切换">
            <button
              type="button"
              className="segment-pill"
              aria-pressed={mediaType === 'all'}
              onClick={() => {
                setPage(1);
                setMediaType('all');
              }}
            >
              <Layers size={14} /> 媒体
            </button>
            <button
              type="button"
              className="segment-pill"
              aria-pressed={mediaType === 'episode'}
              onClick={() => {
                setPage(1);
                setMediaType('episode');
              }}
            >
              <Tv size={14} /> 剧集
            </button>
            <button
              type="button"
              className="segment-pill"
              aria-pressed={mediaType === 'movie'}
              onClick={() => {
                setPage(1);
                setMediaType('movie');
              }}
            >
              <Film size={14} /> 电影
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <a href="/api/export?format=json" className="btn btn-sm" style={{ textDecoration: 'none' }}>
            <Download size={14} /> 导出 JSON
          </a>
          <a href="/api/export?format=csv" className="btn btn-sm" style={{ textDecoration: 'none' }}>
            <Download size={14} /> 导出 CSV
          </a>
        </div>
      </div>

      {data && (
        <LibraryFilterBar
          libraries={data.libraries}
          onChanged={() => {
            onLibraryChanged();
            void load();
          }}
        />
      )}

      {/* Trakt-inspired weekly interactive calendar strip */}
      <div className="week-strip-wrap" role="region" aria-label="按周滑动查看每日观影">
        <button
          type="button"
          className="btn btn-icon btn-sm"
          aria-label="上一周"
          onClick={() => shiftWeek(-1)}
        >
          <ChevronLeft size={16} />
        </button>

        <div className="week-strip-days">
          {weekDays.map((day) => {
            const isSelected = selectedDate === day.ymd;
            const dotCount = Math.min(2, day.count);
            const extra = day.count > 2 ? day.count - 2 : 0;
            return (
              <button
                key={day.ymd}
                type="button"
                className="week-day-btn"
                data-today={day.isToday ? 'true' : undefined}
                aria-pressed={isSelected}
                onClick={() => {
                  setPage(1);
                  setSelectedDate((cur) => (cur === day.ymd ? '' : day.ymd));
                }}
                title={`${day.ymd}：观看 ${day.count} 项${day.minutes > 0 ? ` · ${formatDuration(day.minutes)}` : ''}`}
              >
                <span className="week-day-dow">{day.dow}</span>
                <span className="week-day-num">{day.dayNum}</span>
                <span className="week-day-month">{day.monthNum}</span>
                <span className="week-dots" aria-hidden="true">
                  {Array.from({ length: dotCount }).map((_, idx) => (
                    <span key={idx} className="week-dot" />
                  ))}
                  {extra > 0 && <span>+{extra}</span>}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="btn btn-icon btn-sm"
          aria-label="下一周"
          onClick={() => shiftWeek(1)}
        >
          <ChevronRight size={16} />
        </button>
      </div>

      <div className="filter-bar">
        <search className="search-wrap">
          <form onSubmit={handleSearch} className="input-row">
            <label htmlFor="history-search" className="visually-hidden">
              搜索片名或剧名
            </label>
            <input
              id="history-search"
              type="search"
              className="input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索电影或剧集名称..."
              autoCorrect="off"
              spellCheck={false}
            />
            <button type="submit" className="btn btn-primary">
              <Search size={16} />
              <span>搜索</span>
            </button>
          </form>
        </search>

        {selectedDate && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setPage(1);
              setSelectedDate('');
            }}
          >
            <X size={14} /> 清除日期筛选（{selectedDate}）
          </button>
        )}

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setWeekAnchor(getMondayOfWeek(new Date()));
            setSelectedDate('');
            setPage(1);
          }}
        >
          回到本周
        </button>

        {!selectedDate && (
          <label className="checkbox-row" style={{ fontSize: '0.86rem' }}>
            <input
              type="checkbox"
              checked={includeUndated}
              onChange={(e) => {
                setPage(1);
                setIncludeUndated(e.target.checked);
              }}
            />
            <span>显示无日期旧标记</span>
          </label>
        )}
      </div>

      {loading && !data ? (
        <div className="empty-state">加载中...</div>
      ) : grouped.length === 0 ? (
        <div className="card empty-state">
          <span>{selectedDate ? `${selectedDate} 当天没有观影记录` : '没有找到符合条件的观影记录'}</span>
          {selectedDate && (
            <button type="button" className="btn btn-sm" onClick={() => setSelectedDate('')}>
              查看全部日期
            </button>
          )}
        </div>
      ) : (
        <>
          {grouped.map((g) => {
            const parsed = parseYmdHeader(g.dateKey);
            return (
              <section key={g.dateKey} className="history-day-section">
                <div className="history-day-head">
                  {parsed ? (
                    <div className="history-day-title">
                      <span className="history-day-big">{parsed.dayNum}</span>
                      <div>
                        <div style={{ fontWeight: 650, fontSize: '0.92rem' }}>{parsed.weekday}</div>
                        <div className="muted" style={{ fontSize: '0.78rem' }}>
                          {parsed.monthLabel}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <span style={{ fontWeight: 650 }}>{g.dateKey}</span>
                  )}

                  <span className="muted" style={{ fontSize: '0.84rem' }}>
                    {g.items.length} 个项目 · {formatDuration(g.totalMinutes)}
                  </span>
                </div>

                <div className="history-card-grid">
                  {g.items.map((ev) => {
                    const imgSrc = ev.backdropUrl || ev.posterUrl;
                    const primaryTitle =
                      ev.mediaType === 'episode' ? ev.seriesTitle || ev.title : ev.title;
                    const epCn = formatEpisodeCn(ev.seasonNumber, ev.episodeNumber);
                    const subLine =
                      ev.mediaType === 'episode'
                        ? `${epCn}${ev.title ? ` · ${ev.title}` : ''}`
                        : `${ev.year ? `${ev.year} · ` : ''}电影${ev.runtimeMinutes > 0 ? ` · ${ev.runtimeMinutes} 分钟` : ''}`;

                    return (
                      <article key={ev.id} className="history-card">
                        <div className="still-box">
                          {imgSrc ? (
                            <img src={imgSrc} alt={primaryTitle} loading="lazy" />
                          ) : (
                            <div className="poster-fallback">
                              {ev.mediaType === 'movie' ? <Film size={24} /> : <Tv size={24} />}
                              <span>{primaryTitle}</span>
                            </div>
                          )}

                          <span className="still-badge">
                            {parsed ? `${parsed.badge} ` : ''}
                            {ev.dateKnown === 1 ? formatTimeShort(ev.watchedAt) : '无日期'}
                            {ev.source === 'emby_rewatch' ? ' · 二刷' : ''}
                          </span>

                          <button
                            type="button"
                            className="still-delete-btn"
                            aria-label="删除这条观影记录"
                            title="删除记录（不会在下次同步时重导）"
                            onClick={() => setDeleteTarget(ev)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>

                        <div>
                          <div className="history-card-title" title={primaryTitle}>
                            {primaryTitle}
                          </div>
                          <div className="history-card-sub" title={subLine}>
                            {subLine}
                          </div>
                          <div className="history-card-sub" style={{ fontSize: '0.73rem', opacity: 0.85 }}>
                            {ev.serverName}
                            {ev.libraryName ? ` · ${ev.libraryName}` : ''}
                            {ev.mediaType === 'episode' && ev.runtimeMinutes > 0
                              ? ` · ${ev.runtimeMinutes}m`
                              : ''}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}

          {totalPages > 1 && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                gap: '0.75rem',
                marginBlockStart: '1.25rem',
              }}
            >
              <button
                type="button"
                className="btn btn-sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                上一页
              </button>
              <span className="muted">
                第 {page} / {totalPages} 页（共 {data?.total} 条）
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除这条观影记录？"
        description={
          deleteTarget
            ? `确定从观影历史中移除「${deleteTarget.mediaType === 'episode' ? `${deleteTarget.seriesTitle || ''} ${formatEpisodeCn(deleteTarget.seasonNumber, deleteTarget.episodeNumber)}` : deleteTarget.title}」吗？删除后不会在后续轮询中被重复导入。`
            : ''
        }
        confirmLabel="确认删除"
        destructive
        onConfirm={() => void confirmDelete()}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
