import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from './client.ts';
import type {
  Alert,
  AlertStatus,
  DeviceSettings,
  DeviceSummary,
  FeedCommand,
  FeedEvent,
  ReadingPoint,
  Role,
  User,
} from './types.ts';

/** Dashboard data: every 15 s and on focus. TanStack Query pauses intervals while the tab is hidden. */
const LIVE = { refetchInterval: 15_000, refetchOnWindowFocus: true } as const;

// ---- Auth ----

export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return (await api<{ user: User }>('/auth/me')).user;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 5 * 60_000,
  });
}

/** Demo sign-in to show on the login page; null unless the server has DEMO_EMAIL/DEMO_PASSWORD set. */
export function useDemoLogin() {
  return useQuery({
    queryKey: ['demo-login'],
    queryFn: async () => (await api<{ demo: { email: string; password: string } | null }>('/auth/demo')).demo,
    staleTime: Infinity,
    retry: false,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; password: string }) =>
      api<{ user: User }>('/auth/login', { method: 'POST', body }),
    onSuccess: ({ user }) => qc.setQueryData(['me'], user),
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>('/auth/logout', { method: 'POST' }),
    onSettled: () => {
      qc.clear();
      qc.setQueryData(['me'], null);
    },
  });
}

// ---- Devices & readings ----

export function useDevices() {
  return useQuery({
    queryKey: ['devices'],
    queryFn: () => api<{ devices: DeviceSummary[]; serverTime: string }>('/devices'),
    ...LIVE,
  });
}

function rangeParams(from: Date, to: Date) {
  return new URLSearchParams({ from: from.toISOString(), to: to.toISOString() }).toString();
}

/** Last 24 h for the dashboard sparklines; the window moves forward on every refetch. */
export function useRecentReadings(deviceId: string | undefined) {
  return useQuery({
    queryKey: ['readings', deviceId, 'last24h'],
    queryFn: () => {
      const to = new Date();
      const from = new Date(to.getTime() - 24 * 3600_000);
      return api<{ points: ReadingPoint[] }>(`/devices/${deviceId}/readings?${rangeParams(from, to)}`);
    },
    enabled: !!deviceId,
    ...LIVE,
  });
}

export function useReadings(deviceId: string | undefined, from: Date, to: Date) {
  return useQuery({
    queryKey: ['readings', deviceId, from.toISOString(), to.toISOString()],
    queryFn: () =>
      api<{ points: ReadingPoint[]; bucketMin: number }>(`/devices/${deviceId}/readings?${rangeParams(from, to)}`),
    enabled: !!deviceId,
  });
}

export function readingsCsvUrl(deviceId: string, from: Date, to: Date) {
  return `/api/devices/${deviceId}/readings.csv?${rangeParams(from, to)}`;
}

export function useRecentFeedEvents(deviceId: string | undefined, limit: number) {
  return useQuery({
    queryKey: ['feed-events', deviceId, 'recent', limit],
    queryFn: () => api<{ events: FeedEvent[] }>(`/devices/${deviceId}/feed-events?limit=${limit}`),
    enabled: !!deviceId,
    ...LIVE,
  });
}

export function useFeedEvents(deviceId: string | undefined, from: Date, to: Date) {
  return useQuery({
    queryKey: ['feed-events', deviceId, from.toISOString(), to.toISOString()],
    queryFn: () => api<{ events: FeedEvent[] }>(`/devices/${deviceId}/feed-events?${rangeParams(from, to)}&limit=500`),
    enabled: !!deviceId,
  });
}

// ---- Feeding ----

export function useCreateFeedCommand(deviceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (portionG: number) =>
      api<{ command: FeedCommand }>(`/devices/${deviceId}/feed-commands`, { method: 'POST', body: { portionG } }),
    onSuccess: ({ command }) => {
      qc.setQueryData(['feed-command', command.commandId], command);
      void qc.invalidateQueries({ queryKey: ['devices'] });
    },
  });
}

export const isCommandActive = (c: FeedCommand | undefined) => c?.status === 'queued' || c?.status === 'delivered';

/** Polls every 2 s while the command can still change. */
export function useFeedCommand(commandId: string | null) {
  return useQuery({
    queryKey: ['feed-command', commandId],
    queryFn: async () => (await api<{ command: FeedCommand }>(`/feed-commands/${commandId}`)).command,
    enabled: !!commandId,
    refetchInterval: (query) => (isCommandActive(query.state.data) ? 2_000 : false),
  });
}

// ---- Alerts ----

export function useAlerts(status: AlertStatus) {
  return useQuery({
    queryKey: ['alerts', status],
    queryFn: () => api<{ alerts: Alert[] }>(`/alerts?status=${status}`),
    ...LIVE,
  });
}

export function useAcknowledgeAlert() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ alert: Alert }>(`/alerts/${id}/acknowledge`, { method: 'PATCH' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      void qc.invalidateQueries({ queryKey: ['devices'] });
    },
  });
}

// ---- Admin ----

export function useUpdateSettings(deviceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: DeviceSettings) =>
      api<{ settings: DeviceSettings }>(`/devices/${deviceId}/settings`, { method: 'PUT', body: settings }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['devices'] }),
  });
}

export function useRotateKey(deviceId: string) {
  return useMutation({
    mutationFn: () => api<{ apiKey: string }>(`/devices/${deviceId}/rotate-key`, { method: 'POST' }),
  });
}

export function useUsers(enabled: boolean) {
  return useQuery({ queryKey: ['users'], queryFn: () => api<{ users: User[] }>('/users'), enabled });
}

export function useCreateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; email: string; password: string; role: Role }) =>
      api<{ user: User }>('/users', { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }),
  });
}

export function useUpdateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; role?: Role; active?: boolean }) =>
      api<{ user: User }>(`/users/${id}`, { method: 'PATCH', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }),
  });
}
