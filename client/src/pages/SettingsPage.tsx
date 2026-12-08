import { CircleAlert, CircleCheck, KeyRound, UserPlus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useCreateUser, useRotateKey, useUpdateSettings, useUpdateUser, useUsers } from '../api/hooks.ts';
import type { DeviceSettings, DeviceSummary, Role, User } from '../api/types.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { PageMessage } from '../components/PageMessage.tsx';
import { useCurrentDevice } from '../lib/device.tsx';
import { formatAge, formatDateTime, formatValue } from '../lib/format.ts';
import { useNow } from '../lib/useNow.ts';

export function SettingsPage({ user }: { user: User }) {
  const { device } = useCurrentDevice();
  if (user.role === 'staff') return <PageMessage>Only admins and technicians can open this page.</PageMessage>;
  if (!device) return <PageMessage>Loading…</PageMessage>;
  const admin = user.role === 'admin';

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">{admin ? 'Settings' : 'Diagnostics'}</h1>
      <DiagnosticsCard device={device} />
      {admin && (
        <>
          <SettingsForm key={device.deviceId} device={device} />
          <UsersCard currentUserId={user.id} />
          <KeyRotationCard deviceId={device.deviceId} />
        </>
      )}
    </main>
  );
}

function DiagnosticsCard({ device }: { device: DeviceSummary }) {
  const now = useNow();
  const d = device.diagnostics;
  const volts = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${formatValue(v, 3)} V`);
  const ago = (iso: string | null) => (iso ? `${formatDateTime(iso)} (${formatAge((now - Date.parse(iso)) / 1000)})` : 'Never');
  const rows: [string, string][] = d
    ? [
        ['Base station', device.online ? 'Online' : 'Offline'],
        ['Last contact', ago(d.lastSeenAt)],
        ['Newest reading taken', ago(d.lastReadingAt)],
        ['Newest reading received', ago(d.lastReadingReceivedAt)],
        ['LoRa signal (RSSI)', d.rssi === null ? '—' : `${d.rssi} dBm`],
        ['LoRa SNR', d.snr === null ? '—' : `${formatValue(d.snr, 1)} dB`],
        ['pH probe voltage (Po)', volts(device.latestReading?.phV)],
        ['Turbidity sensor voltage', volts(device.latestReading?.turbidityV)],
        ...(device.sensors.includes('batteryV') ? [['Battery', volts(d.batteryV)] as [string, string]] : []),
        ['Firmware', d.firmwareVersion ?? 'Unknown'],
        ['Device ID', device.deviceId],
      ]
    : [];
  return (
    <section className="card" aria-labelledby="diag-title">
      <h2 id="diag-title" className="mb-3 text-lg font-bold">Device diagnostics</h2>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="font-semibold text-slate-700">{k}</dt>
            <dd className="mb-2 break-words sm:mb-0">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const FIELDS: { key: Exclude<keyof DeviceSettings, 'turbidityAlertAboveNtu'>; label: string; step: string }[] = [
  { key: 'tempMinC', label: 'Minimum water temperature (°C)', step: '0.1' },
  { key: 'tempMaxC', label: 'Maximum water temperature (°C)', step: '0.1' },
  { key: 'phMin', label: 'Minimum pH', step: '0.1' },
  { key: 'phMax', label: 'Maximum pH', step: '0.1' },
  { key: 'feedLowPct', label: 'Feed low alert below (%)', step: '1' },
  { key: 'batteryLowV', label: 'Battery low alert below (V)', step: '0.1' },
  { key: 'portionMinG', label: 'Smallest manual portion (g)', step: '1' },
  { key: 'portionMaxG', label: 'Largest manual portion (g)', step: '1' },
  { key: 'feedCooldownMin', label: 'Wait between manual feedings (min)', step: '1' },
  { key: 'commandTtlSec', label: 'Feed command expires after (s)', step: '1' },
  { key: 'offlineAfterMin', label: 'Mark offline after no contact for (min)', step: '1' },
];

function SettingsForm({ device }: { device: DeviceSummary }) {
  const update = useUpdateSettings(device.deviceId);
  const initial = device.settings;
  const [values, setValues] = useState(() =>
    Object.fromEntries(FIELDS.map((f) => [f.key, String(initial[f.key])])) as Record<string, string>,
  );
  const [turbidityOn, setTurbidityOn] = useState(initial.turbidityAlertAboveNtu !== null);
  const [turbidity, setTurbidity] = useState(String(initial.turbidityAlertAboveNtu ?? ''));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const settings = {
      ...(Object.fromEntries(FIELDS.map((f) => [f.key, Number(values[f.key])])) as Omit<DeviceSettings, 'turbidityAlertAboveNtu'>),
      turbidityAlertAboveNtu: turbidityOn ? Number(turbidity) : null,
    };
    update.mutate(settings);
  };

  return (
    <section className="card" aria-labelledby="settings-title">
      <h2 id="settings-title" className="mb-3 text-lg font-bold">Thresholds and feeding limits</h2>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {FIELDS.map((f) => (
            <div key={f.key}>
              <label htmlFor={f.key} className="label">{f.label}</label>
              <input
                id={f.key}
                className="input"
                type="number"
                inputMode="decimal"
                step={f.step}
                required
                value={values[f.key]}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              />
            </div>
          ))}
        </div>
        <fieldset className="rounded-lg border-2 border-slate-300 p-3">
          <legend className="px-1 font-semibold">Turbidity alert</legend>
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" className="size-6" checked={turbidityOn} onChange={(e) => setTurbidityOn(e.target.checked)} />
            Enable (after setting TURB_CLEAR_V in the field node to your clean-water reading)
          </label>
          {turbidityOn && (
            <div className="mt-2">
              <label htmlFor="turbidity" className="label">Alert when turbidity is above (NTU) — higher means murkier</label>
              <input id="turbidity" className="input" type="number" inputMode="numeric" step="1" min="0" max="4000" required
                value={turbidity} onChange={(e) => setTurbidity(e.target.value)} />
            </div>
          )}
        </fieldset>
        <FormResult error={update.error} success={update.isSuccess ? 'Settings saved.' : null} />
        <button type="submit" className="btn-primary self-start" disabled={update.isPending}>Save settings</button>
      </form>
    </section>
  );
}

function UsersCard({ currentUserId }: { currentUserId: string }) {
  const users = useUsers(true);
  const create = useCreateUser();
  const updateUser = useUpdateUser();
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'staff' as Role });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(form, { onSuccess: () => setForm({ name: '', email: '', password: '', role: 'staff' }) });
  };

  return (
    <section className="card" aria-labelledby="users-title">
      <h2 id="users-title" className="mb-3 text-lg font-bold">Users</h2>
      {users.isPending ? (
        <p>Loading…</p>
      ) : (
        <ul className="flex flex-col divide-y divide-slate-200">
          {users.data?.users.map((u) => (
            <li key={u.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="font-semibold">
                  {u.name} {!u.active && <span className="rounded bg-slate-200 px-1.5 text-sm">Deactivated</span>}
                </p>
                <p className="truncate text-sm text-slate-700">{u.email}</p>
              </div>
              {u.id === currentUserId ? (
                <p className="text-sm text-slate-700">Admin (you)</p>
              ) : (
                <div className="flex gap-2">
                  <select
                    aria-label={`Role for ${u.name}`}
                    className="input w-auto"
                    value={u.role}
                    onChange={(e) => updateUser.mutate({ id: u.id, role: e.target.value as Role })}
                  >
                    <option value="admin">Admin</option>
                    <option value="staff">Staff</option>
                    <option value="technician">Technician</option>
                  </select>
                  <button type="button" className="btn-secondary" onClick={() => updateUser.mutate({ id: u.id, active: !u.active })}>
                    {u.active ? 'Deactivate' : 'Reactivate'}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <FormResult error={updateUser.error} success={null} />

      <form onSubmit={submit} className="mt-4 flex flex-col gap-3 border-t border-slate-300 pt-4">
        <h3 className="font-bold">Add a user</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="new-name" className="label">Name</label>
            <input id="new-name" className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <label htmlFor="new-email" className="label">Email</label>
            <input id="new-email" className="input" type="email" required autoComplete="off" value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </div>
          <div>
            <label htmlFor="new-password" className="label">Temporary password (8+ characters)</label>
            <input id="new-password" className="input" type="password" minLength={8} required autoComplete="new-password"
              value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </div>
          <div>
            <label htmlFor="new-role" className="label">Role</label>
            <select id="new-role" className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              <option value="staff">Staff — view data, feed, acknowledge alerts</option>
              <option value="technician">Technician — view data and diagnostics, export</option>
              <option value="admin">Admin — everything</option>
            </select>
          </div>
        </div>
        <FormResult error={create.error} success={create.isSuccess ? 'User added.' : null} />
        <button type="submit" className="btn-primary self-start" disabled={create.isPending}>
          <UserPlus aria-hidden className="size-5" /> Add user
        </button>
      </form>
    </section>
  );
}

function KeyRotationCard({ deviceId }: { deviceId: string }) {
  const rotate = useRotateKey(deviceId);
  const [confirming, setConfirming] = useState(false);
  return (
    <section className="card" aria-labelledby="key-title">
      <h2 id="key-title" className="mb-2 text-lg font-bold">Device API key</h2>
      <p className="text-slate-800">
        Rotate the key if it may have leaked. The base station stops working until its firmware is updated with the new key.
      </p>
      {rotate.data ? (
        <div className="mt-3 rounded-lg border-2 border-amber-600 bg-amber-50 p-3">
          <p className="font-bold">New key for {deviceId} — copy it now. It will not be shown again.</p>
          <code className="mt-2 block rounded bg-white p-2 font-mono text-sm break-all select-all">{rotate.data.apiKey}</code>
          <button type="button" className="btn-secondary mt-2" onClick={() => void navigator.clipboard?.writeText(rotate.data.apiKey)}>
            Copy key
          </button>
        </div>
      ) : (
        <button type="button" className="btn-danger mt-3" onClick={() => setConfirming(true)} disabled={rotate.isPending}>
          <KeyRound aria-hidden className="size-5" /> Rotate key
        </button>
      )}
      <FormResult error={rotate.error} success={null} />
      <ConfirmDialog
        open={confirming}
        title="Rotate the device key?"
        confirmLabel="Rotate key"
        danger
        onConfirm={() => {
          setConfirming(false);
          rotate.mutate();
        }}
        onCancel={() => setConfirming(false)}
      >
        The current key stops working immediately. The base station will be offline until it is given the new key.
      </ConfirmDialog>
    </section>
  );
}

function FormResult({ error, success }: { error: Error | null; success: string | null }) {
  if (error) {
    return (
      <p role="alert" className="mt-2 flex gap-2 font-semibold text-red-900">
        <CircleAlert aria-hidden className="mt-0.5 size-5 shrink-0" /> {error.message}
      </p>
    );
  }
  if (success) {
    return (
      <p role="status" className="mt-2 flex gap-2 font-semibold text-green-900">
        <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0" /> {success}
      </p>
    );
  }
  return null;
}
