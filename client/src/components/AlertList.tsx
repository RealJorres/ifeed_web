import { AlertTriangle, CheckCircle2, OctagonAlert } from 'lucide-react';
import { useAcknowledgeAlert } from '../api/hooks.ts';
import type { Alert } from '../api/types.ts';
import { formatDateTime } from '../lib/format.ts';

const TYPE_LABELS: Record<Alert['type'], string> = {
  temp_high: 'Water too warm',
  temp_low: 'Water too cold',
  ph_low: 'pH too low (acidic)',
  ph_high: 'pH too high (alkaline)',
  turbidity: 'Murky water',
  feed_low: 'Feed running low',
  battery_low: 'Battery low',
  feed_jam: 'Feeder jammed',
  device_offline: 'Base station offline',
};

export function AlertList({ alerts, emptyText }: { alerts: Alert[]; emptyText: string }) {
  const ack = useAcknowledgeAlert();
  if (alerts.length === 0) {
    return (
      <p className="flex items-center gap-2 text-slate-800">
        <CheckCircle2 aria-hidden className="size-5 text-green-800" />
        {emptyText}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {alerts.map((alert) => {
        const critical = alert.severity === 'critical';
        const Icon = critical ? OctagonAlert : AlertTriangle;
        return (
          <li
            key={alert._id}
            className={`rounded-lg border-2 border-l-8 p-3 ${critical ? 'border-red-700 bg-red-50' : 'border-amber-600 bg-amber-50'}`}
          >
            <div className="flex items-start gap-2">
              <Icon aria-hidden className={`mt-0.5 size-5 shrink-0 ${critical ? 'text-red-800' : 'text-amber-800'}`} />
              <div className="min-w-0 flex-1">
                <p className="font-bold">
                  {critical ? 'Critical' : 'Warning'}: {TYPE_LABELS[alert.type]}
                </p>
                <p className="text-slate-900">{alert.message}</p>
                <p className="mt-1 text-sm text-slate-700">
                  Opened {formatDateTime(alert.openedAt)}
                  {alert.acknowledgedAt && ` · Acknowledged ${formatDateTime(alert.acknowledgedAt)}`}
                  {alert.resolvedAt && ` · Resolved ${formatDateTime(alert.resolvedAt)}`}
                </p>
              </div>
            </div>
            {alert.status === 'open' && (
              <button
                type="button"
                className="btn-secondary mt-2 w-full sm:w-auto"
                disabled={ack.isPending && ack.variables === alert._id}
                onClick={() => ack.mutate(alert._id)}
              >
                Acknowledge
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
