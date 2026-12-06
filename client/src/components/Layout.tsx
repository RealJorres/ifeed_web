import { Bell, History, LayoutDashboard, LogOut, Settings } from 'lucide-react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { useLogout } from '../api/hooks.ts';
import type { User } from '../api/types.ts';
import { useCurrentDevice } from '../lib/device.tsx';

export function Layout({ user }: { user: User }) {
  const { devices, device, select } = useCurrentDevice();
  const logout = useLogout();
  const navigate = useNavigate();
  const openAlerts = device?.openAlertCount ?? 0;

  const links = [
    { to: '/', label: 'Dashboard', Icon: LayoutDashboard, end: true },
    { to: '/history', label: 'History', Icon: History },
    { to: '/alerts', label: openAlerts ? `Alerts (${openAlerts})` : 'Alerts', Icon: Bell },
    ...(user.role !== 'staff' ? [{ to: '/settings', label: user.role === 'admin' ? 'Settings' : 'Diagnostics', Icon: Settings }] : []),
  ];

  return (
    <div className="min-h-dvh">
      <header className="bg-brand-900 text-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-4 py-2">
          <div className="min-w-0">
            <p className="text-lg font-bold">iFEED</p>
            {devices.length > 1 ? (
              <select
                aria-label="Device"
                className="min-h-11 rounded border border-white/60 bg-brand-900 text-sm"
                value={device?.deviceId}
                onChange={(e) => select(e.target.value)}
              >
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.name}
                  </option>
                ))}
              </select>
            ) : (
              <p className="truncate text-sm text-brand-100">{device ? `${device.name} · ${device.location}` : ''}</p>
            )}
          </div>
          <button
            type="button"
            className="btn min-w-11 border border-white/60 px-3 text-white"
            onClick={() => logout.mutate(undefined, { onSettled: () => navigate('/login') })}
          >
            <LogOut aria-hidden className="size-5" />
            <span className="max-sm:sr-only">Sign out</span>
          </button>
        </div>
        <nav aria-label="Main" className="mx-auto max-w-5xl">
          <ul className="grid auto-cols-fr grid-flow-col sm:flex">
            {links.map(({ to, label, Icon, end }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    `flex min-h-12 flex-col items-center justify-center border-b-4 px-2 text-sm font-semibold whitespace-nowrap sm:flex-row sm:gap-1.5 sm:px-4 sm:text-base ${isActive ? 'border-white text-white' : 'border-transparent text-brand-100'}`
                  }
                >
                  <Icon aria-hidden className="size-5 sm:size-4" />
                  {label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <Outlet />
    </div>
  );
}
