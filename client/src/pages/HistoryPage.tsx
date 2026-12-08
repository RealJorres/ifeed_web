import { Download } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { readingsCsvUrl, useFeedEvents, useReadings } from '../api/hooks.ts';
import type { ChartField, ReadingPoint, User } from '../api/types.ts';
import { FeedEventTable } from '../components/FeedEventTable.tsx';
import { PageMessage } from '../components/PageMessage.tsx';
import { useCurrentDevice } from '../lib/device.tsx';
import { formatDate, formatDateTime, formatTime, manilaDay, manilaDayStart } from '../lib/format.ts';

type Preset = '24h' | '7d' | '30d' | 'custom';
const PRESET_HOURS: Record<Exclude<Preset, 'custom'>, number> = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30 };
const PRESET_LABELS: Record<Preset, string> = { '24h': '24 h', '7d': '7 days', '30d': '30 days', custom: 'Custom' };
const DAY_MS = 24 * 3600_000;

function presetRange(preset: Exclude<Preset, 'custom'>) {
  const to = new Date();
  return { from: new Date(to.getTime() - PRESET_HOURS[preset] * 3600_000), to };
}

export default function HistoryPage({ user }: { user: User }) {
  const { device } = useCurrentDevice();
  const [preset, setPreset] = useState<Preset>('24h');
  const [range, setRange] = useState(() => presetRange('24h'));
  const [customFrom, setCustomFrom] = useState(() => manilaDay(Date.now() - 7 * DAY_MS));
  const [customTo, setCustomTo] = useState(() => manilaDay(Date.now()));

  const readings = useReadings(device?.deviceId, range.from, range.to);
  const feedEvents = useFeedEvents(device?.deviceId, range.from, range.to);

  const data = useMemo(
    () => withGaps(readings.data?.points ?? [], (readings.data?.bucketMin ?? 1) * 60_000),
    [readings.data],
  );

  if (!device) return <PageMessage>Loading…</PageMessage>;
  const s = device.settings;
  const canExport = user.role === 'admin' || user.role === 'technician';
  const short = range.to.getTime() - range.from.getTime() <= 2 * DAY_MS;
  const tick = (t: number) => (short ? formatTime(t) : formatDate(t));

  const choose = (p: Preset) => {
    setPreset(p);
    if (p !== 'custom') setRange(presetRange(p));
  };
  const applyCustom = (e: FormEvent) => {
    e.preventDefault();
    const from = manilaDayStart(customFrom);
    const to = new Date(manilaDayStart(customTo).getTime() + DAY_MS - 1);
    if (from < to) setRange({ from, to });
  };

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">History</h1>

      <section className="card flex flex-col gap-3" aria-label="Time range">
        <div className="grid grid-cols-4 gap-2" role="group" aria-label="Range">
          {(Object.keys(PRESET_LABELS) as Preset[]).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={preset === p}
              onClick={() => choose(p)}
              className={`btn border-2 px-1 ${preset === p ? 'border-brand-900 bg-brand-900 text-white' : 'border-slate-500 bg-white'}`}
            >
              {PRESET_LABELS[p]}
            </button>
          ))}
        </div>
        {preset === 'custom' && (
          <form onSubmit={applyCustom} className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <div>
              <label htmlFor="from" className="label">From</label>
              <input id="from" type="date" className="input" value={customFrom} max={customTo} onChange={(e) => setCustomFrom(e.target.value)} required />
            </div>
            <div>
              <label htmlFor="to" className="label">To</label>
              <input id="to" type="date" className="input" value={customTo} min={customFrom} onChange={(e) => setCustomTo(e.target.value)} required />
            </div>
            <button type="submit" className="btn-primary">Show</button>
          </form>
        )}
        <p className="text-sm text-slate-700">
          {formatDateTime(range.from)} – {formatDateTime(range.to)} (Philippine time)
          {readings.data && readings.data.bucketMin > 1 && ` · each point averages ${readings.data.bucketMin} min`}
        </p>
        {canExport && (
          <a className="btn-secondary self-start" href={readingsCsvUrl(device.deviceId, range.from, range.to)} download>
            <Download aria-hidden className="size-5" />
            Download raw data (CSV)
          </a>
        )}
      </section>

      {readings.isPending ? (
        <p className="card">Loading charts…</p>
      ) : readings.error ? (
        <p className="card font-semibold text-red-900">{readings.error.message}</p>
      ) : data.length === 0 ? (
        <p className="card">No readings in this period.</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Chart title="Water temperature (°C)" data={data} field="temperatureC" tick={tick} range={range}
            refs={[{ y: s.tempMaxC, label: `Max ${s.tempMaxC}` }, { y: s.tempMinC, label: `Min ${s.tempMinC}`, below: true }]} />
          <Chart title="pH" data={data} field="ph" tick={tick} range={range}
            refs={[{ y: s.phMax, label: `Max ${s.phMax}` }, { y: s.phMin, label: `Min ${s.phMin}`, below: true }]} />
          <Chart title="Turbidity (NTU, higher = murkier)" data={data} field="turbidityNtu" tick={tick} range={range}
            refs={s.turbidityAlertAboveNtu === null ? [] : [{ y: s.turbidityAlertAboveNtu, label: `Alert ${s.turbidityAlertAboveNtu}` }]} />
          {device.sensors.includes('feedLevelPct') && (
            <Chart title="Feed level (%)" data={data} field="feedLevelPct" tick={tick} range={range}
              refs={[{ y: s.feedLowPct, label: `Low ${s.feedLowPct}%`, below: true }]} />
          )}
          {device.sensors.includes('batteryV') && (
            <Chart title="Battery (V)" data={data} field="batteryV" tick={tick} range={range}
              refs={[{ y: s.batteryLowV, label: `Low ${s.batteryLowV}`, below: true }]} />
          )}
        </div>
      )}

      <section className="card" aria-labelledby="feedings-title">
        <h2 id="feedings-title" className="mb-3 text-lg font-bold">Feedings</h2>
        {feedEvents.isPending ? <p>Loading…</p> : <FeedEventTable events={feedEvents.data?.events ?? []} caption="Feedings in range" />}
      </section>
    </main>
  );
}

type Row = Omit<ReadingPoint, 'ts'> & { t: number };

/** Inserts empty rows where data is missing so offline periods show as gaps, not straight lines. */
function withGaps(points: ReadingPoint[], bucketMs: number): Row[] {
  const rows: Row[] = [];
  for (const p of points) {
    const t = Date.parse(p.ts);
    const prev = rows[rows.length - 1];
    if (prev && t - prev.t > 2 * bucketMs) {
      rows.push({ t: prev.t + bucketMs, temperatureC: null, ph: null, turbidityNtu: null, feedLevelPct: null, batteryV: null });
    }
    rows.push({ ...p, t });
  }
  return rows;
}

interface ChartProps {
  title: string;
  data: Row[];
  field: ChartField;
  tick: (t: number) => string;
  range: { from: Date; to: Date };
  /** `below`: a lower limit, labelled above its line so the label stays clear of the x-axis. */
  refs: { y: number; label: string; below?: boolean }[];
}

function Chart({ title, data, field, tick, range, refs }: ChartProps) {
  return (
    <section className="card" aria-label={title}>
      <h2 className="mb-2 font-bold">{title}</h2>
      <div className="h-56">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
            <CartesianGrid stroke="#cbd5e1" strokeDasharray="3 3" />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={[range.from.getTime(), range.to.getTime()]}
              tickFormatter={tick}
              tick={{ fill: '#1e293b', fontSize: 12 }}
              minTickGap={24}
            />
            <YAxis domain={['auto', 'auto']} tick={{ fill: '#1e293b', fontSize: 12 }} width={56} />
            <Tooltip
              labelFormatter={(t) => formatDateTime(Number(t))}
              formatter={(v) => (typeof v === 'number' ? v.toFixed(2) : String(v))}
            />
            {refs.map((r) => (
              <ReferenceLine key={r.label} y={r.y} stroke="#b91c1c" strokeDasharray="6 4" ifOverflow="extendDomain"
                label={{ value: r.label, position: r.below ? 'insideBottomRight' : 'insideTopRight', fill: '#991b1b', fontSize: 12 }} />
            ))}
            <Line type="monotone" dataKey={field} stroke="#0c4a6e" strokeWidth={2} dot={false} isAnimationActive={false} name={title} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
