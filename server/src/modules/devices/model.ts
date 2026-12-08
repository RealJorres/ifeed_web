import mongoose, { Schema, type Types } from 'mongoose';

export interface DeviceSettings {
  tempMinC: number;
  tempMaxC: number;
  phMin: number;
  phMax: number;
  /** null = turbidity alerts off (e.g. until the sensor's clean-water voltage is calibrated). Higher NTU = murkier. */
  turbidityAlertAboveNtu: number | null;
  feedLowPct: number;
  batteryLowV: number;
  portionMinG: number;
  portionMaxG: number;
  feedCooldownMin: number;
  commandTtlSec: number;
  offlineAfterMin: number;
}

export const DEFAULT_SETTINGS: DeviceSettings = {
  tempMinC: 24,
  tempMaxC: 32,
  phMin: 6.5,
  phMax: 8.5,
  turbidityAlertAboveNtu: null,
  feedLowPct: 20,
  batteryLowV: 12.0,
  portionMinG: 10,
  portionMaxG: 3000,
  feedCooldownMin: 15,
  commandTtlSec: 120,
  offlineAfterMin: 5,
};

const settingsSchema = new Schema(
  {
    tempMinC: { type: Number, default: DEFAULT_SETTINGS.tempMinC },
    tempMaxC: { type: Number, default: DEFAULT_SETTINGS.tempMaxC },
    phMin: { type: Number, default: DEFAULT_SETTINGS.phMin },
    phMax: { type: Number, default: DEFAULT_SETTINGS.phMax },
    turbidityAlertAboveNtu: { type: Number, default: null },
    feedLowPct: { type: Number, default: DEFAULT_SETTINGS.feedLowPct },
    batteryLowV: { type: Number, default: DEFAULT_SETTINGS.batteryLowV },
    portionMinG: { type: Number, default: DEFAULT_SETTINGS.portionMinG },
    portionMaxG: { type: Number, default: DEFAULT_SETTINGS.portionMaxG },
    feedCooldownMin: { type: Number, default: DEFAULT_SETTINGS.feedCooldownMin },
    commandTtlSec: { type: Number, default: DEFAULT_SETTINGS.commandTtlSec },
    offlineAfterMin: { type: Number, default: DEFAULT_SETTINGS.offlineAfterMin },
  },
  { _id: false },
);

export interface DeviceRecord {
  _id: Types.ObjectId;
  deviceId: string;
  name: string;
  location: string;
  lastSeenAt: Date | null;
  firmwareVersion: string | null;
  /** Sensor fields this device has ever sent a value for (see SENSOR_FIELDS). Unfitted sensors stay out of the UI. */
  sensors: string[];
  settings: DeviceSettings;
  createdAt: Date;
}

const deviceSchema = new Schema(
  {
    deviceId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    location: { type: String, default: '', trim: true },
    // SHA-256 (hex) of the device API key. The key itself is never stored.
    apiKeyHash: { type: String, required: true, unique: true, select: false },
    lastSeenAt: { type: Date, default: null },
    firmwareVersion: { type: String, default: null },
    sensors: { type: [String], default: [] },
    settings: { type: settingsSchema, default: () => ({}) },
  },
  { timestamps: true },
);

export const Device = mongoose.model('Device', deviceSchema);

export function isOnline(device: Pick<DeviceRecord, 'lastSeenAt' | 'settings'>, now = new Date()): boolean {
  if (!device.lastSeenAt) return false;
  return now.getTime() - device.lastSeenAt.getTime() <= device.settings.offlineAfterMin * 60_000;
}
