import { createHash, randomBytes } from 'node:crypto';
import { trusted } from '../../db.ts';
import { HttpError } from '../../lib/http.ts';
import { Alert } from '../alerts/model.ts';
import { availablePortions, feedAvailability } from '../feed/service.ts';
import { latestReading } from '../readings/service.ts';
import type { Role } from '../users/model.ts';
import { DEFAULT_SETTINGS, Device, isOnline, type DeviceRecord, type DeviceSettings } from './model.ts';

/** 32 random bytes, base64url. Shown once; only its SHA-256 is stored. */
export function generateDeviceKey(): { key: string; hash: string } {
  const key = randomBytes(32).toString('base64url');
  return { key, hash: hashDeviceKey(key) };
}

export function hashDeviceKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/**
 * Devices are read with lean(), which doesn't apply schema defaults, so give devices created before a
 * setting (or the sensors list) existed their default values. Runs once at startup; cheap when nothing is missing.
 */
export async function backfillDeviceDefaults(): Promise<void> {
  const missing = <T>(path: string, value: T) =>
    Device.updateMany({ [path]: trusted({ $exists: false }) }, { $set: { [path]: value } });
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) await missing(`settings.${key}`, value);
  await missing('sensors', []);
  // Replaced by turbidityAlertAboveNtu (the field node reports NTU, where higher = murkier). It's no longer
  // in the schema, so Mongoose would drop it from the update: use the driver directly.
  await Device.collection.updateMany(
    { 'settings.turbidityAlertBelowV': { $exists: true } },
    { $unset: { 'settings.turbidityAlertBelowV': '' } },
  );
}

export async function getDevice(deviceId: string): Promise<DeviceRecord> {
  const device = await Device.findOne({ deviceId }).lean<DeviceRecord>();
  if (!device) throw new HttpError(404, 'Device not found.');
  return device;
}

const DIAGNOSTIC_ROLES: Role[] = ['admin', 'technician'];

export async function listDevicesWithStatus(role: Role, now = new Date()) {
  const devices = await Device.find().sort({ deviceId: 1 }).lean<DeviceRecord[]>();
  return Promise.all(
    devices.map(async (device) => {
      const [reading, openAlertCount, feed] = await Promise.all([
        latestReading(device.deviceId),
        Alert.countDocuments({ deviceId: device.deviceId, status: 'open' }),
        feedAvailability(device, now),
      ]);
      return {
        deviceId: device.deviceId,
        name: device.name,
        location: device.location,
        online: isOnline(device, now),
        lastSeenAt: device.lastSeenAt,
        dataAgeSec: reading ? Math.max(0, Math.round((now.getTime() - reading.ts.getTime()) / 1000)) : null,
        latestReading: reading && {
          ts: reading.ts,
          temperatureC: reading.temperatureC,
          turbidityV: reading.turbidityV,
          turbidityNtu: reading.turbidityNtu,
          ph: reading.ph,
          phV: reading.phV,
          feedLevelPct: reading.feedLevelPct,
          batteryV: reading.batteryV,
        },
        openAlertCount,
        sensors: device.sensors ?? [],
        settings: device.settings,
        feed,
        feedPortionsG: availablePortions(device.settings),
        // Radio and firmware details are for admins and technicians only.
        ...(DIAGNOSTIC_ROLES.includes(role) && {
          diagnostics: {
            rssi: reading?.rssi ?? null,
            snr: reading?.snr ?? null,
            batteryV: reading?.batteryV ?? null,
            firmwareVersion: device.firmwareVersion,
            lastSeenAt: device.lastSeenAt,
            lastReadingAt: reading?.ts ?? null,
            lastReadingReceivedAt: reading?.receivedAt ?? null,
          },
        }),
      };
    }),
  );
}

export async function updateSettings(deviceId: string, settings: DeviceSettings): Promise<DeviceSettings> {
  const device = await Device.findOneAndUpdate(
    { deviceId },
    { $set: { settings } },
    { returnDocument: 'after', runValidators: true },
  ).lean<DeviceRecord>();
  if (!device) throw new HttpError(404, 'Device not found.');
  return device.settings;
}

export async function rotateDeviceKey(deviceId: string): Promise<string> {
  const { key, hash } = generateDeviceKey();
  const result = await Device.updateOne({ deviceId }, { $set: { apiKeyHash: hash } });
  if (result.matchedCount === 0) throw new HttpError(404, 'Device not found.');
  return key;
}
