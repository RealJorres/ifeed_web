import type { ReactNode } from 'react';
import type { ReadingPoint } from '../api/types.ts';
import type { Level } from '../lib/status.ts';
import { Sparkline } from './Sparkline.tsx';
import { StatusBadge } from './StatusBadge.tsx';

interface Props {
  title: string;
  icon: ReactNode;
  value: string;
  unit: string;
  level: Level;
  /** False when the data is stale or offline: the value is shown as "last known", never as live. */
  live: boolean;
  asOf: string | null;
  limits: string;
  points: ReadingPoint[];
  field: 'temperatureC' | 'turbidityV' | 'feedLevelPct' | 'batteryV';
}

export function MetricCard({ title, icon, value, unit, level, live, asOf, limits, points, field }: Props) {
  return (
    <section className="card flex flex-col gap-2" aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold text-slate-800">
          {icon}
          {title}
        </h2>
        <StatusBadge level={level} stale={!live} />
      </div>
      <p className={live ? 'text-slate-950' : 'text-slate-500'}>
        <span className="text-4xl font-bold tabular-nums">{value}</span>
        <span className="ml-1 text-lg font-semibold">{unit}</span>
      </p>
      {!live && asOf && <p className="text-sm font-semibold text-slate-700">Last known value, from {asOf}</p>}
      <p className="text-sm text-slate-700">{limits}</p>
      <div className="text-brand-700">
        <Sparkline points={points} field={field} label={title} />
      </div>
    </section>
  );
}
