import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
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
import { MediaImage } from '../components/MediaImage';
import { YearCalendar } from '../components/YearCalendar';

interface HistoryPageProps {
  refreshSignal: number;
  onDataChanged: () => void;
}

const WEEKDAY_FULL = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const MONTH_CN = [
  '一月', '二月', '三月', '四月', '五月', '六月',
  '七月', '八月', '九月', '十月', '十一月', '十二月',
];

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

export function HistoryPage({ refreshSignal, onDataChanged }: HistoryPageProps) {
  const currentYear = new Date().getFullYear();
  const [query, setQuery] = useState('');
  const [submittedQ, setSubmittedQ] = useState('');
  const [mediaType, setMediaType] = useState<'all' | 'episode' | 'movie'>('all');
  const [calendarYear, setCalendarYear] = useState<number>(currentYear);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<WatchEventItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getHistory({
        q: submittedQ,
        type: mediaType,
        date: selectedDate || undefined,
        page,
      });
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [submittedQ, mediaType, selectedDate, page]);

  useEffect(() => {
    void load();
  }, [load, refreshSignal]);

  const selectableYears = useMemo(() => {
    const set = new Set<number>([currentYear, calendarYear]);
    for (const y of data?.availableYears || []) {
      const n = Number(y);
      if (Number.isFinite(n) && n >= 1970) set.add(n);
    }
    return Array.from(set).sort((a, b) => b - a);
  }, [data, currentYear, calendarYear]);

  const grouped = useMemo(() => {
    const items = data?.items || [];
    const groups: Array<{ dateKey: string; items: WatchEventItem[]; totalMinutes: number }> = [];
    const map = new Map<string, { dateKey: string; items: WatchEventItem[]; totalMinutes: number }>();

    for (const item of items) {
      const key = item.localDate || '未知日期';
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
    onDataChanged();
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <div>
      <div className="section-header" style={{ marginBlockEnd: '0.75rem' }}>
        <h1 style={{ margin: 0, fontSize: '1.25rem' }}>观影历史</h1>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <a href="/api/export?format=json" className="btn btn-sm" style={{ textDecoration: 'none' }}>
            <Download size={14} /> 导出 JSON
          </a>
          <a href="/api/export?format=csv" className="btn btn-sm" style={{ textDecoration: 'none' }}>
            <Download size={14} /> 导出 CSV
          </a>
        </div>
      </div>

      {/* Unified toolbar above calendar so filtered episodes sit directly beneath the calendar */}
      <div className="history-toolbar">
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

        <search className="search-wrap">
          <form onSubmit={handleSearch} className="input-row">
            <label htmlFor="history-search" className="visually-hidden">
              搜索片名或剧名
            </label>
            <input
              id="history-search"
              type="search"
              className="input"
              style={{ minBlockSize: '38px', paddingBlock: '0.35rem' }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索电影或剧集名称..."
              autoCorrect="off"
              spellCheck={false}
            />
            <button type="submit" className="btn btn-primary btn-sm">
              <Search size={15} />
              <span>搜索</span>
            </button>
          </form>
        </search>
      </div>

      {/* 12-month interactive heatmap calendar */}
      <section className="card section" aria-label="年度观影日历">
        <div className="section-header" style={{ marginBlockEnd: calendarOpen ? '0.75rem' : 0 }}>
          <h2 className="section-title">
            <Calendar size={18} /> {calendarYear} 年观影日历
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            {selectedDate && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setPage(1);
                  setSelectedDate('');
                }}
              >
                <X size={14} /> 清除筛选（{selectedDate}）
              </button>
            )}

            {calendarOpen && (
              <div className="year-stepper" role="group" aria-label="切换年份">
                <button
                  type="button"
                  className="btn btn-icon btn-sm"
                  aria-label="上一年"
                  onClick={() => setCalendarYear((y) => y - 1)}
                >
                  <ChevronLeft size={15} />
                </button>
                <select
                  aria-label="选择年份"
                  className="select year-select"
                  value={calendarYear}
                  onChange={(e) => setCalendarYear(Number(e.target.value))}
                >
                  {selectableYears.map((y) => (
                    <option key={y} value={y}>
                      {y} 年
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-icon btn-sm"
                  aria-label="下一年"
                  disabled={calendarYear >= currentYear}
                  onClick={() => setCalendarYear((y) => Math.min(currentYear, y + 1))}
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            )}

            <button
              type="button"
              className="btn btn-sm"
              aria-expanded={calendarOpen}
              onClick={() => setCalendarOpen((v) => !v)}
            >
              {calendarOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              <span>{calendarOpen ? '收起' : '展开'}</span>
            </button>
          </div>
        </div>

        {calendarOpen && (
          <YearCalendar
            year={calendarYear}
            points={data?.calendarCounts || []}
            selectedDate={selectedDate}
            onSelectDate={(ymd) => {
              setPage(1);
              setSelectedDate((cur) => (cur === ymd ? '' : ymd));
            }}
          />
        )}
      </section>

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
                          <MediaImage
                            src={ev.backdropUrl}
                            fallbackSrc={ev.posterUrl}
                            alt={primaryTitle}
                            fallback={
                              <div className="poster-fallback">
                                {ev.mediaType === 'movie' ? <Film size={24} /> : <Tv size={24} />}
                                <span>{primaryTitle}</span>
                              </div>
                            }
                          />

                          <span className="still-badge">
                            {parsed ? `${parsed.badge} ` : ''}
                            {formatTimeShort(ev.watchedAt)}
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
