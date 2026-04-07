import React, { useMemo, useState } from 'react';

interface HeatmapDataItem {
  day: number;
  hour: number;
  count: number;
}

interface HeatmapProps {
  data: HeatmapDataItem[];
  maxCount?: number;
  onCellClick?: (day: number, hour: number) => void;
}

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

// Detect dark mode and return appropriate color stops
function getColorStops(): [string, string, string, string] {
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark') {
    return ['#1b222a', '#2a5040', '#6bd8cb', '#93d5aa']; // dark: dark bg → muted green → teal → light green
  }
  return ['#eceef0', '#93d5aa', '#006a61', '#004326']; // light: light bg → light green → teal → dark green
}

function interpolateColor(ratio: number): string {
  const [c0, c1, c2, c3] = getColorStops();
  if (ratio === 0) return c0;

  if (ratio <= 0.33) {
    const t = ratio / 0.33;
    return lerpColor(c0, c1, t);
  } else if (ratio <= 0.66) {
    const t = (ratio - 0.33) / 0.33;
    return lerpColor(c1, c2, t);
  } else {
    const t = (ratio - 0.66) / 0.34;
    return lerpColor(c2, c3, t);
  }
}

function lerpColor(a: string, b: string, t: number): string {
  const parse = (hex: string) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
  const ca = parse(a);
  const cb = parse(b);
  const r = Math.round(ca[0] + (cb[0] - ca[0]) * t);
  const g = Math.round(ca[1] + (cb[1] - ca[1]) * t);
  const bl = Math.round(ca[2] + (cb[2] - ca[2]) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

const Heatmap: React.FC<HeatmapProps> = ({ data, maxCount, onCellClick }) => {
  const [tooltip, setTooltip] = useState<{
    x: number;
    y: number;
    day: number;
    hour: number;
    count: number;
  } | null>(null);

  const { grid, computedMax } = useMemo(() => {
    const grid: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
    let computedMax = 0;

    for (const item of data) {
      if (item.day >= 0 && item.day < 7 && item.hour >= 0 && item.hour < 24) {
        grid[item.day][item.hour] = item.count;
        if (item.count > computedMax) computedMax = item.count;
      }
    }

    return { grid, computedMax };
  }, [data]);

  const max = maxCount ?? computedMax;

  return (
    <div style={{ position: 'relative', userSelect: 'none' }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '48px repeat(24, 1fr)',
          gridTemplateRows: '28px repeat(7, 40px)',
          gap: 2,
          fontSize: 11,
        }}
      >
        {/* Top-left empty cell */}
        <div />

        {/* Hour labels */}
        {HOURS.map((h) => (
          <div
            key={`h-${h}`}
            style={{
              color: 'var(--cm-outline)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 10,
            }}
          >
            {h}
          </div>
        ))}

        {/* Rows: day label + cells */}
        {DAY_LABELS.map((dayLabel, dayIndex) => (
          <React.Fragment key={`row-${dayIndex}`}>
            <div
              style={{
                color: 'var(--cm-outline)',
                display: 'flex',
                alignItems: 'center',
                paddingRight: 8,
                fontSize: 11,
                justifyContent: 'flex-end',
              }}
            >
              {dayLabel}
            </div>
            {HOURS.map((hour) => {
              const count = grid[dayIndex][hour];
              const ratio = max > 0 ? count / max : 0;
              const bgColor = interpolateColor(ratio);

              return (
                <div
                  key={`cell-${dayIndex}-${hour}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => onCellClick?.(dayIndex, hour)}
                  onMouseEnter={(e) => {
                    const rect = (
                      e.currentTarget as HTMLElement
                    ).getBoundingClientRect();
                    const parentRect = (
                      e.currentTarget.closest('[style]') as HTMLElement
                    )?.getBoundingClientRect();
                    setTooltip({
                      x: rect.left - (parentRect?.left ?? 0) + rect.width / 2,
                      y: rect.top - (parentRect?.top ?? 0) - 4,
                      day: dayIndex,
                      hour,
                      count,
                    });
                  }}
                  onMouseLeave={() => setTooltip(null)}
                  style={{
                    backgroundColor: bgColor,
                    borderRadius: 3,
                    cursor: onCellClick ? 'pointer' : 'default',
                    transition: 'opacity 0.15s',
                    minHeight: 18,
                    maxHeight: 40,
                  }}
                  onFocus={() => {}}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      onCellClick?.(dayIndex, hour);
                    }
                  }}
                />
              );
            })}
          </React.Fragment>
        ))}
      </div>

      {/* Tooltip */}
      {tooltip && (
        <div
          style={{
            position: 'absolute',
            left: tooltip.x,
            top: tooltip.y,
            transform: 'translate(-50%, -100%)',
            background: 'rgba(15, 23, 42, 0.9)',
            backdropFilter: 'blur(12px)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: 6,
            padding: '6px 10px',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            zIndex: 10,
          }}
        >
          <span style={{ color: '#F8FAFC', fontSize: 11 }}>
            {DAY_LABELS[tooltip.day]} {tooltip.hour}:00 — {tooltip.count}
          </span>
        </div>
      )}
    </div>
  );
};

export default Heatmap;
