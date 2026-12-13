import { useMemo, useState } from 'react';
import { formatDuration, HeatmapPoint } from '../api';

interface HeatmapProps {
  points: HeatmapPoint[];
  year?: string; // 'all' (last 365 days) or '2026'
  selectedDate?: string;
  onSelectDate?: (date: string) => void;
}

function getLevel(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function Heatmap({ points, year = 'all', selectedDate, onSelectDate }: HeatmapProps) {
  const [hovered, setHovered] = useState<{ date: string; count: number; minutes: number } | null>(null);

  const cells = useMemo(() => {
    const map = new Map<string, { count: number; minutes: number }>();
    for (const p of points) {
      map.set(p.date, { count: p.count, minutes: p.minutes });
    }

    let start: Date;
    let end: Date;
    if (year !== 'all' && /^\d{4}$/.test(year)) {
      const y = Number(year);
      start = new Date(y, 0, 1);
      end = new Date(y, 11, 31);
    } else {
      end = new Date();
      end.setHours(0, 0, 0, 0);
      start = new Date(end);
      start.setDate(start.getDate() - 364);
    }

    // Pad start back to Sunday so rows align cleanly Sun-Sat
    const paddedStart = new Date(start);
    paddedStart.setDate(paddedStart.getDate() - paddedStart.getDay());

    const list: Array<{ date: string; count: number; minutes: number; inRange: boolean }> = [];
    const cur = new Date(paddedStart);
    while (cur <= end) {
      const key = fmtDate(cur);
      const inRange = cur >= start;
      const hit = inRange ? map.get(key) : undefined;
      list.push({
        date: key,
        count: hit?.count ?? 0,
        minutes: hit?.minutes ?? 0,
        inRange,
      });
      cur.setDate(cur.getDate() + 1);
    }
    return list;
  }, [points, year]);

  const activeInfo = useMemo(() => {
    if (hovered) return hovered;
    if (selectedDate) {
      const match = cells.find((c) => c.inRange && c.date === selectedDate);
      if (match) return match;
      return { date: selectedDate, count: 0, minutes: 0 };
    }
    return null;
  }, [hovered, selectedDate, cells]);

  return (
    <div>
      <div className="heatmap-wrap">
        <div className="heatmap-grid" role="grid" aria-label="每日观影热力图">
          {cells.map((cell) =>
            cell.inRange ? (
              <button
                key={cell.date}
                type="button"
                className="heatmap-cell"
                data-level={getLevel(cell.count)}
                data-selected={selectedDate === cell.date ? 'true' : undefined}
                aria-pressed={onSelectDate ? selectedDate === cell.date : undefined}
                title={`${cell.date}：观看 ${cell.count} 项${cell.minutes > 0 ? ` · ${formatDuration(cell.minutes)}` : ''}`}
                aria-label={`${cell.date}，观看 ${cell.count} 项`}
                onMouseEnter={() => setHovered(cell)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => {
                  setHovered(cell);
                  if (onSelectDate) onSelectDate(cell.date);
                }}
              />
            ) : (
              <span key={cell.date} style={{ inlineSize: 12, blockSize: 12 }} />
            ),
          )}
        </div>
      </div>
      <div className="heatmap-footer">
        <span>
          {activeInfo
            ? `${activeInfo.date}：观看 ${activeInfo.count} 项${activeInfo.minutes > 0 ? ` · ${formatDuration(activeInfo.minutes)}` : ''}`
            : onSelectDate
              ? '点击任意日期方块，即可筛选当天观影记录'
              : '点击或悬停日期方块查看当日观影详情'}
        </span>
        <span className="heatmap-legend" aria-hidden="true">
          <span>少</span>
          {[0, 1, 2, 3, 4].map((lv) => (
            <span key={lv} className="heatmap-cell" data-level={lv} style={{ display: 'inline-block' }} />
          ))}
          <span>多</span>
        </span>
      </div>
    </div>
  );
}
