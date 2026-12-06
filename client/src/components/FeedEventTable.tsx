import type { FeedEvent } from '../api/types.ts';
import { formatDateTime, formatGrams } from '../lib/format.ts';

const SOURCE_LABELS: Record<FeedEvent['source'], string> = {
  schedule: 'Scheduled',
  manual_web: 'Manual (web)',
  manual_button: 'Manual (button)',
};

export function FeedEventTable({ events, caption }: { events: FeedEvent[]; caption: string }) {
  if (events.length === 0) return <p className="text-slate-800">No feedings recorded in this period.</p>;
  return (
    <div className="-mx-4 overflow-x-auto px-4">
      <table className="w-full text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b-2 border-slate-400 text-sm text-slate-800">
            <th scope="col" className="py-2 pr-3">Time</th>
            <th scope="col" className="py-2 pr-3">Type</th>
            <th scope="col" className="py-2 text-right">Fed</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e._id} className="border-b border-slate-200">
              <td className="py-2 pr-3 whitespace-nowrap">{formatDateTime(e.ts)}</td>
              <td className="py-2 pr-3">{SOURCE_LABELS[e.source]}</td>
              <td className="py-2 text-right tabular-nums whitespace-nowrap">
                {e.dispensedG === null ? '—' : formatGrams(e.dispensedG)}
                {e.portionG !== null && <span className="text-sm text-slate-600"> / {formatGrams(e.portionG)}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
