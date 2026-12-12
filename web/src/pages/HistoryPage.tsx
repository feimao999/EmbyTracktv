import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Film, Search, Trash2, Tv } from 'lucide-react';
import {
  api,
  formatDuration,
  formatEpisodeCode,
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

export function HistoryPage({ refreshSignal, onLibraryChanged }: HistoryPageProps) {
  const [query, setQuery] = useState('');
  const [submittedQ, setSubmittedQ] = useState('');
  const [mediaType, setMediaType] = useState('all');
  const [includeUndated, setIncludeUndated] = useState(false);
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
        includeUndated,
        page,
      });
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [submittedQ, mediaType, includeUndated, page]);

  useEffect(() => {
    void load();
  }, [load, refreshSignal]);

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
        <h1 style={{ margin: 0, fontSize: '1.25rem' }}>观影历史时间线</h1>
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

        <select
          aria-label="影片类型筛选"
          className="select"
          style={{ inlineSize: 'auto', minInlineSize: '120px' }}
          value={mediaType}
          onChange={(e) => {
            setPage(1);
            setMediaType(e.target.value);
          }}
        >
          <option value="all">全部类型</option>
          <option value="movie">仅电影</option>
          <option value="episode">仅剧集</option>
        </select>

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
      </div>

      {loading && !data ? (
        <div className="empty-state">加载中...</div>
      ) : grouped.length === 0 ? (
        <div className="card empty-state">没有找到符合条件的观影记录</div>
      ) : (
        <>
          {grouped.map((g) => (
            <section key={g.dateKey} className="day-group">
              <div className="day-group-header">
                <span>{g.dateKey}</span>
                <span className="muted" style={{ fontWeight: 500 }}>
                  {g.items.length} 项 · {formatDuration(g.totalMinutes)}
                </span>
              </div>
              <div className="timeline-list">
                {g.items.map((ev) => {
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
                          {ev.year && <span className="tag">{ev.year}</span>}
                          {ev.source === 'emby_rewatch' && <span className="tag">二刷</span>}
                        </div>
                        <div className="timeline-meta">
                          {ev.dateKnown === 1 && <span>{formatTimeShort(ev.watchedAt)}</span>}
                          {ev.runtimeMinutes > 0 && <span>{ev.runtimeMinutes} 分钟</span>}
                          {ev.serverName && <span>{ev.serverName}</span>}
                          {ev.libraryName && <span>· {ev.libraryName}</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-icon btn-sm"
                        aria-label="删除这条观影记录"
                        title="删除记录（不会在下次同步时重新导入）"
                        onClick={() => setDeleteTarget(ev)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}

          {totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.75rem', marginBlockStart: '1.25rem' }}>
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
            ? `确定从观影历史中移除「${deleteTarget.mediaType === 'episode' ? `${deleteTarget.seriesTitle || ''} ${formatEpisodeCode(deleteTarget.seasonNumber, deleteTarget.episodeNumber)}` : deleteTarget.title}」吗？删除后不会在后续轮询中被重复导入。`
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
