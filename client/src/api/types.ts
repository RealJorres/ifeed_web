// Shapes returned by the iFEED server. Dates arrive as ISO 8601 strings (UTC).

export type Role = 'admin' | 'staff' | 'technician';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  createdAt?: string;
}

export interface DeviceSettings {
  tempMinC: number;
  tempMaxC: number;
  phMin: number;
  phMax: number;
  /** null = turbidity alerts off. Higher NTU = murkier. */
  turbidityAlertAboveNtu: number | null;
  feedLowPct: number;
  batteryLowV: number;
  portionMinG: number;
  portionMaxG: number;
  feedCooldownMin: number;
  commandTtlSec: number;
  offlineAfterMin: number;
}

export interface LatestReading {
  ts: string;
  temperatureC: number | null;
  turbidityV: number | null;
  turbidityNtu: number | null;
  ph: number | null;
  phV: number | null;
  feedLevelPct: number | null;
  batteryV: number | null;
}

export interface FeedAvailability {
  available: boolean;
  code: 'portion' | 'offline' | 'pending' | 'cooldown' | null;
  reason: string | null;
  pendingCommandId: string | null;
  cooldownEndsAt: string | null;
}

export interface Diagnostics {
  rssi: number | null;
  snr: number | null;
  batteryV: number | null;
  firmwareVersion: string | null;
  lastSeenAt: string | null;
  lastReadingAt: string | null;
  lastReadingReceivedAt: string | null;
}

export interface DeviceSummary {
  deviceId: string;
  name: string;
  location: string;
  online: boolean;
  lastSeenAt: string | null;
  dataAgeSec: number | null;
  latestReading: LatestReading | null;
  openAlertCount: number;
  /** Sensor fields this device has ever reported. Feed level and battery are hidden until they appear here. */
  sensors: string[];
  settings: DeviceSettings;
  feed: FeedAvailability;
  /** The portions a user can request right now, from the server. */
  feedPortionsG: number[];
  diagnostics?: Diagnostics;
}

export interface ReadingPoint {
  ts: string;
  temperatureC: number | null;
  ph: number | null;
  turbidityNtu: number | null;
  feedLevelPct: number | null;
  batteryV: number | null;
}

/** The averaged values a chart or sparkline can plot. */
export type ChartField = Exclude<keyof ReadingPoint, 'ts'>;

export type CommandStatus = 'queued' | 'delivered' | 'executed' | 'failed' | 'expired' | 'unconfirmed';

export interface FeedCommand {
  commandId: string;
  deviceId: string;
  portionG: number;
  status: CommandStatus;
  createdAt: string;
  deliveredAt: string | null;
  completedAt: string | null;
  expiresAt: string;
  result: { dispensedG: number | null; error: string | null };
}

export interface FeedEvent {
  _id: string;
  deviceId: string;
  ts: string;
  source: 'schedule' | 'manual_web' | 'manual_button';
  portionG: number | null;
  dispensedG: number | null;
  commandId: string | null;
}

export type AlertStatus = 'open' | 'acknowledged' | 'resolved';

export interface Alert {
  _id: string;
  deviceId: string;
  type: 'temp_high' | 'temp_low' | 'ph_low' | 'ph_high' | 'turbidity' | 'feed_low' | 'battery_low' | 'feed_jam' | 'device_offline';
  severity: 'warning' | 'critical';
  value: number | null;
  message: string;
  status: AlertStatus;
  openedAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
}
