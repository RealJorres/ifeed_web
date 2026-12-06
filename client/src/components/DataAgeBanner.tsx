import { Clock, RadioTower, WifiOff } from 'lucide-react';
import type { DeviceSummary } from '../api/types.ts';
import { formatAge, formatDateTime } from '../lib/format.ts';
import { freshness } from '../lib/status.ts';

interface Props {
  device: DeviceSummary;
  serverNowMs: number;
  /** The last refresh from the server failed (phone offline, server down). */
  fetchFailed: boolean;
}

/** Always-visible statement of how old the numbers on screen are. */
export function DataAgeBanner({ device, serverNowMs, fetchFailed }: Props) {
  const state = freshness(device, serverNowMs);
  const ts = device.latestReading?.ts;
  const age = ts ? formatAge((serverNowMs - Date.parse(ts)) / 1000) : null;
  const lastSeen = device.lastSeenAt ? formatAge((serverNowMs - Date.parse(device.lastSeenAt)) / 1000) : null;

  const variants = {
    live: {
      className: 'bg-white text-slate-900 border-slate-300',
      Icon: RadioTower,
      title: `Updated ${age}`,
      detail: 'Base station connected. Readings are current.',
    },
    stale: {
      className: 'bg-amber-100 text-amber-950 border-amber-500',
      Icon: Clock,
      title: `Stale data — updated ${age}`,
      detail: `The base station is online, but no new readings have arrived from the cage since ${ts ? formatDateTime(ts) : '—'}.`,
    },
    offline: {
      className: 'bg-red-700 text-white border-red-900',
      Icon: WifiOff,
      title: `Offline — data from ${age}`,
      detail: `No contact with the base station ${lastSeen ? `since ${lastSeen}` : 'yet'}. Values below are old.`,
    },
    nodata: {
      className: 'bg-slate-200 text-slate-900 border-slate-400',
      Icon: WifiOff,
      title: 'No data yet',
      detail: device.lastSeenAt
        ? 'The base station has connected but has not sent readings.'
        : 'The base station has never connected.',
    },
  } as const;
  const v = variants[state];

  return (
    <div role="status" className={`sticky top-0 z-10 flex items-start gap-3 border-b-2 px-4 py-2 ${v.className}`}>
      <v.Icon aria-hidden className="mt-0.5 size-6 shrink-0" />
      <div className="min-w-0">
        <p className="font-bold">{v.title}</p>
        <p className="text-sm">{v.detail}</p>
        {fetchFailed && (
          <p className="text-sm font-semibold">Can't reach the iFEED server right now — retrying. Numbers may be out of date.</p>
        )}
      </div>
    </div>
  );
}
