import { useMemo } from 'react';

export interface Series {
  label: string;
  points: Array<[number, number]>; // [unix seconds, value]
}

const COLORS = ['#007aff', '#af52de', '#ff9500', '#34c759', '#ff3b30', '#5ac8fa'];

/**
 * A small inline-SVG line chart. Deliberately dependency-free: the whole job is
 * a polyline per series plus a y-axis, and a charting library would be larger
 * than the feature.
 */
export default function TimeSeriesChart({
  series,
  height = 200,
  unit = '%',
  max,
}: {
  series: Series[];
  height?: number;
  unit?: string;
  max?: number;
}) {
  const view = useMemo(() => {
    const all = series.flatMap((s) => s.points);
    if (all.length === 0) return null;
    const xs = all.map(([t]) => t);
    const ys = all.map(([, v]) => v);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    // A flat line at zero should still render along the bottom, not fill the
    // whole box, so the ceiling never collapses to the data's own max.
    const maxY = max ?? Math.max(1, ...ys) * 1.1;
    return { minX, maxX: maxX === minX ? minX + 1 : maxX, maxY };
  }, [series, max]);

  if (!view) {
    return (
      <div
        style={{ height }}
        className="flex items-center justify-center rounded-xl border border-ink/10 text-xs text-ink/30"
      >
        No samples in this window.
      </div>
    );
  }

  const W = 800;
  const H = height;
  const padL = 40;
  const padB = 18;
  const x = (t: number) => padL + ((t - view.minX) / (view.maxX - view.minX)) * (W - padL - 8);
  const y = (v: number) => H - padB - (v / view.maxY) * (H - padB - 8);

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((f) => view.maxY * f);

  return (
    <div className="rounded-xl border border-ink/10 bg-surface p-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }}>
        {gridLines.map((value) => (
          <g key={value}>
            <line x1={padL} x2={W - 8} y1={y(value)} y2={y(value)} stroke="rgba(0,0,0,0.06)" />
            <text x={4} y={y(value) + 4} fill="rgba(0,0,0,0.4)" fontSize="10">
              {value.toFixed(0)}
              {unit}
            </text>
          </g>
        ))}
        {series.map((s, i) => (
          <polyline
            key={s.label}
            fill="none"
            stroke={COLORS[i % COLORS.length]}
            strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
            points={s.points.map(([t, v]) => `${x(t)},${y(v)}`).join(' ')}
          />
        ))}
      </svg>
      <div className="flex flex-wrap gap-3 px-2 pt-1">
        {series.map((s, i) => (
          <span key={s.label} className="flex items-center gap-1.5 text-[11px] text-ink/50">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ background: COLORS[i % COLORS.length] }}
            />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
