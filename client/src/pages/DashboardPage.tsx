import { BatteryMedium, Droplets, FlaskConical, Package, Thermometer } from 'lucide-react';
import { Link } from 'react-router';
import { useAlerts, useRecentFeedEvents, useRecentReadings } from '../api/hooks.ts';
import type { User } from '../api/types.ts';
import { AlertList } from '../components/AlertList.tsx';
import { DataAgeBanner } from '../components/DataAgeBanner.tsx';
import { FeedEventTable } from '../components/FeedEventTable.tsx';
import { FeedPanel } from '../components/FeedPanel.tsx';
import { MetricCard } from '../components/MetricCard.tsx';
import { PageMessage } from '../components/PageMessage.tsx';
import { useCurrentDevice } from '../lib/device.tsx';
import { formatDateTime, formatValue } from '../lib/format.ts';
import { batteryLevel, feedLevelLevel, freshness, phLevel, temperatureLevel, turbidityLevel } from '../lib/status.ts';
import { useNow } from '../lib/useNow.ts';

export function DashboardPage({ user }: { user: User }) {
  const { query, device, clockOffsetMs } = useCurrentDevice();
  const now = useNow();
  const readings = useRecentReadings(device?.deviceId);
  const feedings = useRecentFeedEvents(device?.deviceId, 5);
  const alerts = useAlerts('open');

  if (query.isPending) return <PageMessage>Loading…</PageMessage>;
  if (!device) {
    return <PageMessage>{query.error ? query.error.message : 'No devices yet. An admin can add one with the seed tool.'}</PageMessage>;
  }

  const serverNow = now + clockOffsetMs;
  const live = freshness(device, serverNow) === 'live';
  const r = device.latestReading;
  const s = device.settings;
  const points = readings.data?.points ?? [];
  const asOf = r ? formatDateTime(r.ts) : null;
  const canFeed = user.role === 'admin' || user.role === 'staff';
  // Only shown once the device has reported these sensors (the current field node has neither).
  const hasFeedLevel = device.sensors.includes('feedLevelPct');
  const hasBattery = device.sensors.includes('batteryV');
  const deviceAlerts = (alerts.data?.alerts ?? []).filter((a) => a.deviceId === device.deviceId);

  return (
    <>
      <DataAgeBanner device={device} serverNowMs={serverNow} fetchFailed={query.isRefetchError} />
      <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
        <h1 className="sr-only">Dashboard</h1>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <MetricCard
            title="Water temperature"
            icon={<Thermometer aria-hidden className="size-5" />}
            value={formatValue(r?.temperatureC, 1)}
            unit="°C"
            level={temperatureLevel(r?.temperatureC ?? null, s)}
            live={live}
            asOf={asOf}
            limits={`Safe range ${s.tempMinC}–${s.tempMaxC} °C`}
            points={points}
            field="temperatureC"
          />
          <MetricCard
            title="pH"
            icon={<FlaskConical aria-hidden className="size-5" />}
            value={formatValue(r?.ph, 2)}
            unit=""
            level={phLevel(r?.ph ?? null, s)}
            live={live}
            asOf={asOf}
            limits={`Safe range ${s.phMin}–${s.phMax}`}
            points={points}
            field="ph"
          />
          <MetricCard
            title="Turbidity"
            icon={<Droplets aria-hidden className="size-5" />}
            value={formatValue(r?.turbidityNtu, 0)}
            unit="NTU"
            level={turbidityLevel(r?.turbidityNtu ?? null, s)}
            live={live}
            asOf={asOf}
            limits={
              s.turbidityAlertAboveNtu === null
                ? 'Higher = murkier. No alert set (add a limit in Settings).'
                : `Higher = murkier. Alert above ${s.turbidityAlertAboveNtu} NTU.`
            }
            points={points}
            field="turbidityNtu"
          />
          {hasFeedLevel && (
            <MetricCard
              title="Feed level"
              icon={<Package aria-hidden className="size-5" />}
              value={formatValue(r?.feedLevelPct, 0)}
              unit="%"
              level={feedLevelLevel(r?.feedLevelPct ?? null, s)}
              live={live}
              asOf={asOf}
              limits={`Refill alert below ${s.feedLowPct}%`}
              points={points}
              field="feedLevelPct"
            />
          )}
          {hasBattery && (
            <MetricCard
              title="Battery"
              icon={<BatteryMedium aria-hidden className="size-5" />}
              value={formatValue(r?.batteryV, 2)}
              unit="V"
              level={batteryLevel(r?.batteryV ?? null, s)}
              live={live}
              asOf={asOf}
              limits={`Low below ${s.batteryLowV} V`}
              points={points}
              field="batteryV"
            />
          )}
        </div>

        {canFeed && <FeedPanel device={device} />}

        <section className="card" aria-labelledby="alerts-title">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="alerts-title" className="text-lg font-bold">
              Open alerts
            </h2>
            <Link to="/alerts" className="flex min-h-11 items-center font-semibold text-brand-800 underline">
              All alerts
            </Link>
          </div>
          {alerts.isPending ? <p>Loading…</p> : <AlertList alerts={deviceAlerts} emptyText="No open alerts." />}
        </section>

        <section className="card" aria-labelledby="feedings-title">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="feedings-title" className="text-lg font-bold">
              Last 5 feedings
            </h2>
            <Link to="/history" className="flex min-h-11 items-center font-semibold text-brand-800 underline">
              History
            </Link>
          </div>
          {feedings.isPending ? (
            <p>Loading…</p>
          ) : (
            <FeedEventTable events={feedings.data?.events ?? []} caption="Last 5 feedings" />
          )}
        </section>
      </main>
    </>
  );
}
