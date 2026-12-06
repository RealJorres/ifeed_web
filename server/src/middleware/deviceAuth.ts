import { timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { HttpError } from '../lib/http.ts';
import { Device, type DeviceRecord } from '../modules/devices/model.ts';
import { hashDeviceKey } from '../modules/devices/service.ts';
import { resolveAlert } from '../modules/alerts/service.ts';

/**
 * Device authentication: X-Device-Key header only. Session cookies are never
 * consulted here, so a logged-in browser cannot call device routes.
 */
export const deviceAuth: RequestHandler = async (req, _res, next) => {
  const key = req.get('x-device-key');
  if (!key || key.length > 128) throw new HttpError(401, 'Invalid device key');

  const hash = hashDeviceKey(key);
  const device = await Device.findOne({ apiKeyHash: hash }).select('+apiKeyHash').lean<DeviceRecord & { apiKeyHash: string }>();
  if (!device || !timingSafeEqual(Buffer.from(device.apiKeyHash, 'hex'), Buffer.from(hash, 'hex'))) {
    throw new HttpError(401, 'Invalid device key');
  }

  const now = new Date();
  await Device.updateOne({ _id: device._id }, { $set: { lastSeenAt: now } });
  // The base node is reachable again.
  await resolveAlert(device.deviceId, 'device_offline', now);

  const { apiKeyHash: _omit, ...rest } = device;
  req.device = { ...rest, lastSeenAt: now };
  next();
};

export function currentDevice(req: Request): DeviceRecord {
  if (!req.device) throw new HttpError(401, 'Invalid device key');
  return req.device;
}
