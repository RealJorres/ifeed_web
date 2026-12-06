import type { ReadingPoint } from '../api/types.ts';

type Field = 'temperatureC' | 'turbidityV' | 'feedLevelPct' | 'batteryV';

/** A tiny 24 h trend line. Plain SVG keeps the dashboard light on slow connections. */
export function Sparkline({ points, field, label }: { points: ReadingPoint[]; field: Field; label: string }) {
  const values = points.flatMap((p) => (p[field] === null ? [] : [{ t: Date.parse(p.ts), v: p[field] as number }]));
  if (values.length < 2) {
    return <p className="h-10 text-sm text-slate-600">Not enough data for a 24 h trend.</p>;
  }
  const w = 200;
  const h = 40;
  const t0 = values[0]!.t;
  const t1 = values[values.length - 1]!.t;
  const vs = values.map((p) => p.v);
  const min = Math.min(...vs);
  const max = Math.max(...vs);
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * w;
  const y = (v: number) => h - 2 - ((v - min) / Math.max(1e-9, max - min)) * (h - 4);
  const d = values.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-10 w-full" role="img" aria-label={`${label}, last 24 hours`}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
