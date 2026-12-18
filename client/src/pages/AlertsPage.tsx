import { useState } from 'react';
import { errorText } from '../api/client.ts';
import { useAlerts } from '../api/hooks.ts';
import type { AlertStatus } from '../api/types.ts';
import { AlertList } from '../components/AlertList.tsx';

const TABS: { status: AlertStatus; label: string; empty: string }[] = [
  { status: 'open', label: 'Open', empty: 'No open alerts.' },
  { status: 'acknowledged', label: 'Acknowledged', empty: 'No acknowledged alerts waiting to clear.' },
  { status: 'resolved', label: 'Resolved', empty: 'No resolved alerts yet.' },
];

export function AlertsPage() {
  const [status, setStatus] = useState<AlertStatus>('open');
  const alerts = useAlerts(status);
  const tab = TABS.find((t) => t.status === status)!;

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">Alerts</h1>
      <div role="tablist" aria-label="Alert status" className="grid grid-cols-3 gap-2">
        {TABS.map((t) => (
          <button
            key={t.status}
            id={`tab-${t.status}`}
            role="tab"
            type="button"
            aria-selected={status === t.status}
            aria-controls="alerts-panel"
            onClick={() => setStatus(t.status)}
            className={`btn border-2 px-1 ${status === t.status ? 'border-brand-900 bg-brand-900 text-white' : 'border-slate-500 bg-white'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <section id="alerts-panel" role="tabpanel" aria-labelledby={`tab-${status}`} className="card">
        {alerts.isPending ? (
          <p>Loading…</p>
        ) : alerts.error ? (
          <p className="font-semibold text-red-900">{errorText(alerts.error, 'Alerts will load as soon as the iFEED server is back.')}</p>
        ) : (
          <AlertList alerts={alerts.data.alerts} emptyText={tab.empty} />
        )}
      </section>
    </main>
  );
}
