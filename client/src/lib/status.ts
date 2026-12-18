import type { DeviceSettings, DeviceSummary } from '../api/types.ts';

export type Level = 'ok' | 'warning' | 'critical' | 'unknown';

export function temperatureLevel(v: number | null, s: DeviceSettings): Level {
  if (v === null) return 'unknown';
  if (v > s.tempMaxC || v < s.tempMinC) return 'critical';
  if (v > s.tempMaxC - 1 || v < s.tempMinC + 1) return 'warning';
  return 'ok';
}

export function phLevel(v: number | null, s: DeviceSettings): Level {
  if (v === null) return 'unknown';
  return v < s.phMin || v > s.phMax ? 'warning' : 'ok';
}

export function turbidityLevel(ntu: number | null, s: DeviceSettings): Level {
  if (ntu === null) return 'unknown';
  if (s.turbidityAlertAboveNtu === null) return 'ok';
  return ntu > s.turbidityAlertAboveNtu ? 'warning' : 'ok';
}

export function feedLevelLevel(v: number | null, s: DeviceSettings): Level {
  if (v === null) return 'unknown';
  return v < s.feedLowPct ? 'warning' : 'ok';
}

export function batteryLevel(v: number | null, s: DeviceSettings): Level {
  if (v === null) return 'unknown';
  return v < s.batteryLowV ? 'warning' : 'ok';
}

export type Freshness = 'live' | 'stale' | 'offline' | 'nodata';

export function freshness(device: DeviceSummary, serverNowMs: number): Freshness {
  const limitMs = device.settings.offlineAfterMin * 60_000;
  const lastSeen = device.lastSeenAt ? Date.parse(device.lastSeenAt) : null;
  if (lastSeen === null || serverNowMs - lastSeen > limitMs) return device.latestReading ? 'offline' : 'nodata';
  if (!device.latestReading) return 'nodata';
  return serverNowMs - Date.parse(device.latestReading.ts) > limitMs ? 'stale' : 'live';
}
