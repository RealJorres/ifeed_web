import type { Logger } from 'pino';
import { trusted } from '../db.ts';
import { formatManilaTime, minutesBetween } from '../lib/time.ts';
import { openAlert } from '../modules/alerts/service.ts';
import { Device, isOnline, type DeviceRecord } from '../modules/devices/model.ts';
import { expireCommands, markUnconfirmed } from '../modules/feed/service.ts';

const INTERVAL_MS = 60_000;

/** One pass of the background job. Safe to run repeatedly. */
export async function runSweep(now = new Date()) {
  const expired = await expireCommands(now);
  const unconfirmed = await markUnconfirmed(now);

  // (c) Offline alerts. Devices that have never connected are not installed yet, so they are skipped.
  // Resolution happens in deviceAuth, the moment the base node calls in again.
  let offline = 0;
  const devices = await Device.find({ lastSeenAt: trusted({ $ne: null }) }).lean<DeviceRecord[]>();
  for (const device of devices) {
    if (isOnline(device, now) || !device.lastSeenAt) continue;
    offline++;
    await openAlert(
      device.deviceId,
      'device_offline',
      'critical',
      minutesBetween(device.lastSeenAt, now),
      `No contact from the base station since ${formatManilaTime(device.lastSeenAt)}.`,
      now,
    );
  }
  return { expired, unconfirmed, offline };
}

export function startSweeper(logger: Logger): () => void {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const result = await runSweep();
      if (result.expired || result.unconfirmed) logger.info(result, 'sweeper updated commands');
    } catch (err) {
      logger.error({ err }, 'sweeper failed');
    } finally {
      running = false;
    }
  }, INTERVAL_MS);
  return () => clearInterval(timer);
}
