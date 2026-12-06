import mongoose, { Schema, type Types } from 'mongoose';

export interface DeviceSettings {
  tempMinC: number;
  tempMaxC: number;
  /** null = turbidity alerts disabled until the sensor is calibrated. Lower volts = murkier. */
  turbidityAlertBelowV: number | null;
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
  turbidityAlertBelowV: null,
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
    turbidityAlertBelowV: { type: Number, default: null },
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
    settings: { type: settingsSchema, default: () => ({}) },
  },
  { timestamps: true },
);

export const Device = mongoose.model('Device', deviceSchema);

export function isOnline(device: Pick<DeviceRecord, 'lastSeenAt' | 'settings'>, now = new Date()): boolean {
  if (!device.lastSeenAt) return false;
  return now.getTime() - device.lastSeenAt.getTime() <= device.settings.offlineAfterMin * 60_000;
}
