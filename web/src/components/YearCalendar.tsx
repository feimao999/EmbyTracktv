import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDuration, HeatmapPoint } from '../api';

interface YearCalendarProps {
  year: number;
  points: HeatmapPoint[];
  selectedDate: string;
  onSelectDate: (ymd: string) => void;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const MONTHS = Array.from({ length: 12 }, (_, i) => i);

function getLevel(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function YearCalendar({ year, points, selectedDate, onSelectDate }: YearCalendarProps) {
  const [hovered, setHovered] = useState<{ date: string; count: number; minutes: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const now = new Date();
  const todayYmd = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

  const pointMap = useMemo(() => {
    const m = new Map<string, { count: number; minutes: number }>();
    for (const p of points) {
      m.set(p.date, { count: p.count, minutes: p.minutes });
    }
    return m;
  }, [points]);

  const monthsData = useMemo(() => {
    return MONTHS.map((monthIdx) => {
      const firstDay = new Date(year, monthIdx, 1);
      const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
      // Monday-first offset (0=Mon .. 6=Sun)
      const leadingBlanks = (firstDay.getDay() + 6) % 7;

      let monthWatches = 0;
      const days: Array<{
        day: number;
        ymd: string;
        count: number;
        minutes: number;
        isToday: boolean;
      }> = [];

      for (let d = 1; d <= daysInMonth; d++) {
        const ymd = `${year}-${pad2(monthIdx + 1)}-${pad2(d)}`;
        const hit = pointMap.get(ymd);
        const count = hit?.count ?? 0;
        const minutes = hit?.minutes ?? 0;
        monthWatches += count;
        days.push({
          day: d,
          ymd,
          count,
          minutes,
          isToday: ymd === todayYmd,
        });
      }

      return {
        monthIdx,
        label: `${monthIdx + 1}月`,
        leadingBlanks,
        monthWatches,
        days,
      };
    });
  }, [year, pointMap, todayYmd]);

  // On mobile horizontal swipe layout, auto-scroll to current month (for current year) or latest active month
  useEffect(() => {
    const container = gridRef.current;
    if (!container) return;
    if (!window.matchMedia('(max-width: 720px)').matches) return;

    let targetMonth = now.getFullYear() === year ? now.getMonth() : 11;
    if (selectedDate && selectedDate.startsWith(`${year}-`)) {
      targetMonth = Math.max(0, Math.min(11, Number(selectedDate.slice(5, 7)) - 1));
    } else if (now.getFullYear() !== year) {
      const lastActive = [...monthsData].reverse().find((m) => m.monthWatches > 0);
      if (lastActive) targetMonth = lastActive.monthIdx;
    }

    const card = container.querySelector<HTMLElement>(`[data-month-idx="${targetMonth}"]`);
    if (card) {
      container.scrollTo({
        left: Math.max(0, card.offsetLeft - container.offsetLeft),
        behavior: 'auto',
      });
    }
  }, [year, selectedDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeInfo = useMemo(() => {
    if (hovered) return hovered;
    if (selectedDate) {
      const hit = pointMap.get(selectedDate);
      return { date: selectedDate, count: hit?.count ?? 0, minutes: hit?.minutes ?? 0 };
    }
    return null;
  }, [hovered, selectedDate, pointMap]);

  return (
    <div>
      <div ref={gridRef} className="year-cal-grid" role="region" aria-label={`${year} 年观影日历`}>
        {monthsData.map((m) => (
          <div key={m.monthIdx} data-month-idx={m.monthIdx} className="month-cal-card">
            <div className="month-cal-head">
              <span className="month-cal-title">{m.label}</span>
              {m.monthWatches > 0 && <span className="month-cal-count">{m.monthWatches} 项</span>}
            </div>

            <div className="month-cal-dow" aria-hidden="true">
              {WEEKDAYS.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>

            <div className="month-cal-days">
              {Array.from({ length: m.leadingBlanks }).map((_, idx) => (
                <span key={`blank-${idx}`} className="month-cal-blank" aria-hidden="true" />
              ))}

              {m.days.map((d) => {
                const isSelected = selectedDate === d.ymd;
                const level = getLevel(d.count);
                return (
                  <button
                    key={d.ymd}
                    type="button"
                    className="cal-day-cell"
                    data-level={level}
                    data-today={d.isToday ? 'true' : undefined}
                    data-selected={isSelected ? 'true' : undefined}
                    aria-pressed={isSelected}
                    title={`${d.ymd}：观看 ${d.count} 项${d.minutes > 0 ? ` · ${formatDuration(d.minutes)}` : ''}`}
                    aria-label={`${d.ymd}，观看 ${d.count} 项`}
                    onMouseEnter={() => setHovered({ date: d.ymd, count: d.count, minutes: d.minutes })}
                    onMouseLeave={() => setHovered(null)}
                    onClick={() => onSelectDate(d.ymd)}
                  >
                    {d.day}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="heatmap-footer">
        <span>
          {activeInfo
            ? `${activeInfo.date}：观看 ${activeInfo.count} 项${activeInfo.minutes > 0 ? ` · ${formatDuration(activeInfo.minutes)}` : ''}`
            : '点击任意日期即可筛选当天观影记录（手机端可左右滑动切换月份）'}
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
