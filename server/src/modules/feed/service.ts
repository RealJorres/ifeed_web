import { isDuplicateKeyError, trusted } from '../../db.ts';
import { HttpError } from '../../lib/http.ts';
import { formatManilaTime, minutesBetween } from '../../lib/time.ts';
import { openAlert, resolveAlert } from '../alerts/service.ts';
import { Device, isOnline, type DeviceRecord, type DeviceSettings } from '../devices/model.ts';
import { MAX_FUTURE_MS } from '../readings/service.ts';
import {
  FeedCommand,
  FeedEvent,
  MANUAL_SOURCES,
  PENDING_STATUSES,
  type FeedCommandRecord,
  type FeedSource,
} from './model.ts';
import type { AckBody, EventItem } from './schemas.ts';

/** How long after expiresAt a delivered command may go without an ack before it is "unconfirmed". */
export const ACK_GRACE_MS = 60_000;

export type FeedBlockCode = 'portion' | 'offline' | 'pending' | 'cooldown';

export function toPublicCommand(c: FeedCommandRecord) {
  return {
    commandId: c.commandId,
    deviceId: c.deviceId,
    portionG: c.portionG,
    status: c.status,
    createdAt: c.createdAt,
    deliveredAt: c.deliveredAt,
    completedAt: c.completedAt,
    expiresAt: c.expiresAt,
    result: { dispensedG: c.result.dispensedG, error: c.result.error },
  };
}

/** Most recent manual feeding that did (or may have) dispensed feed. */
async function lastManualFeedAt(deviceId: string): Promise<Date | null> {
  const [event, unconfirmed] = await Promise.all([
    FeedEvent.findOne({ deviceId, source: trusted({ $in: MANUAL_SOURCES }) })
      .sort({ ts: -1 })
      .lean<{ ts: Date }>(),
    // An unconfirmed command may have fed, so it counts toward the cooldown.
    FeedCommand.findOne({ deviceId, status: 'unconfirmed' }).sort({ createdAt: -1 }).lean<FeedCommandRecord>(),
  ]);
  const times = [event?.ts, unconfirmed?.deliveredAt ?? unconfirmed?.createdAt].filter((d): d is Date => !!d);
  return times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null;
}

export interface FeedAvailability {
  available: boolean;
  code: FeedBlockCode | null;
  reason: string | null;
  pendingCommandId: string | null;
  cooldownEndsAt: Date | null;
}

/** Whether a manual feed may be requested now, and if not, why (checked in the documented order). */
export async function feedAvailability(device: DeviceRecord, now = new Date()): Promise<FeedAvailability> {
  // Don't wait up to a minute for the sweeper to release an expired command.
  await expireCommands(now);
  const pending = await FeedCommand.findOne({
    deviceId: device.deviceId,
    status: trusted({ $in: PENDING_STATUSES }),
  }).lean<FeedCommandRecord>();
  const blocked = (code: FeedBlockCode, reason: string, cooldownEndsAt: Date | null = null): FeedAvailability => ({
    available: false,
    code,
    reason,
    pendingCommandId: pending?.commandId ?? null,
    cooldownEndsAt,
  });

  if (!isOnline(device, now)) {
    const reason = device.lastSeenAt
      ? `The base station has been offline since ${formatManilaTime(device.lastSeenAt)} ` +
        `(${minutesBetween(device.lastSeenAt, now)} min ago), so the feeder can't receive commands.`
      : "The base station has never connected, so the feeder can't receive commands.";
    return blocked('offline', reason);
  }
  if (pending) {
    return blocked('pending', 'Another feeding is still in progress. Wait for it to finish before feeding again.');
  }
  const last = await lastManualFeedAt(device.deviceId);
  if (last && device.settings.feedCooldownMin > 0) {
    const endsAt = new Date(last.getTime() + device.settings.feedCooldownMin * 60_000);
    if (endsAt > now) {
      return blocked(
        'cooldown',
        `Feeding is paused to prevent overfeeding. The last manual feeding was at ${formatManilaTime(last)}; ` +
          `you can feed again at ${formatManilaTime(endsAt)}.`,
        endsAt,
      );
    }
  }
  return { available: true, code: null, reason: null, pendingCommandId: null, cooldownEndsAt: null };
}

/** The only portions a user can request. The device's min/max settings can narrow this list. */
const PORTION_PRESETS_G = [500, 1000, 2000, 3000];

export function availablePortions({ portionMinG, portionMaxG }: DeviceSettings): number[] {
  return PORTION_PRESETS_G.filter((g) => g >= portionMinG && g <= portionMaxG);
}

const gramsLabel = (g: number) => (g >= 1000 ? `${g / 1000} kg` : `${g} g`);

export async function createFeedCommand(device: DeviceRecord, portionG: number, userId: string, now = new Date()) {
  const { commandTtlSec } = device.settings;
  const portions = availablePortions(device.settings);
  if (!portions.includes(portionG)) {
    const reason = portions.length
      ? `Choose one of these portions: ${portions.map(gramsLabel).join(', ')}.`
      : "No portion fits this device's limits. An admin can change them in Settings.";
    throw new HttpError(409, reason, 'portion');
  }
  const availability = await feedAvailability(device, now);
  if (!availability.available && availability.code && availability.reason) {
    throw new HttpError(409, availability.reason, availability.code);
  }
  try {
    const command = await FeedCommand.create({
      deviceId: device.deviceId,
      portionG,
      requestedBy: userId,
      expiresAt: new Date(now.getTime() + commandTtlSec * 1000),
    });
    return toPublicCommand(command.toObject<FeedCommandRecord>());
  } catch (err) {
    // Two people pressed Feed at the same moment; the unique index let only one through.
    if (isDuplicateKeyError(err)) {
      throw new HttpError(409, 'Another feeding is still in progress. Wait for it to finish before feeding again.', 'pending');
    }
    throw err;
  }
}

export async function getCommand(commandId: string) {
  // The UI polls this; report expiry as soon as it happens rather than at the next sweep.
  await expireCommands(new Date());
  const command = await FeedCommand.findOne({ commandId }).lean<FeedCommandRecord>();
  if (!command) throw new HttpError(404, 'Feeding command not found.');
  return toPublicCommand(command);
}

/** Atomically hands the oldest live queued command to the base node. */
export async function takeNextCommand(deviceId: string, now = new Date()) {
  return FeedCommand.findOneAndUpdate(
    { deviceId, status: 'queued', expiresAt: trusted({ $gt: now }) },
    { $set: { status: 'delivered', deliveredAt: now } },
    { sort: { createdAt: 1 }, returnDocument: 'after' },
  ).lean<FeedCommandRecord>();
}

/**
 * Records the device's result. Idempotent: acks for an executed/failed command
 * change nothing. A late ack for an "unconfirmed" command still applies — the truth wins.
 */
export async function ackCommand(deviceId: string, commandId: string, ack: AckBody, now = new Date()) {
  const existing = await FeedCommand.findOne({ commandId, deviceId }).lean<FeedCommandRecord>();
  if (!existing) throw new HttpError(404, 'Command not found');
  if (existing.status === 'executed' || existing.status === 'failed') {
    return { commandId, status: existing.status };
  }
  if (existing.status === 'queued' || existing.status === 'expired') {
    throw new HttpError(409, `Command was never delivered (status: ${existing.status})`);
  }

  const dispensedG = ack.dispensedG ?? null;
  const updated = await FeedCommand.findOneAndUpdate(
    { _id: existing._id, status: trusted({ $in: ['delivered', 'unconfirmed'] }) },
    {
      $set: {
        status: ack.status,
        completedAt: now,
        'result.dispensedG': dispensedG,
        'result.error': ack.status === 'failed' ? (ack.error ?? 'Feeder reported a failure') : null,
      },
    },
    { returnDocument: 'after' },
  ).lean<FeedCommandRecord>();
  if (!updated) {
    // A concurrent ack won the race; report what it recorded.
    const current = await FeedCommand.findById(existing._id).lean<FeedCommandRecord>();
    return { commandId, status: current?.status ?? existing.status };
  }

  if (ack.status === 'executed' || (dispensedG ?? 0) > 0) {
    await recordFeedEvent({
      deviceId,
      ts: now,
      source: 'manual_web',
      portionG: updated.portionG,
      dispensedG,
      commandId,
    });
  }
  if (ack.status === 'executed') await resolveAlert(deviceId, 'feed_jam', now);
  return { commandId, status: updated.status };
}

interface FeedEventInput {
  deviceId: string;
  ts: Date;
  source: FeedSource;
  portionG: number | null;
  dispensedG: number | null;
  commandId: string | null;
}

/** Returns false if the event was already recorded. */
async function recordFeedEvent(event: FeedEventInput): Promise<boolean> {
  try {
    if (event.commandId) {
      const { commandId, ...rest } = event;
      const result = await FeedEvent.updateOne({ commandId }, { $setOnInsert: rest }, { upsert: true });
      return result.upsertedCount > 0;
    }
    await FeedEvent.create(event);
    return true;
  } catch (err) {
    if (isDuplicateKeyError(err)) return false;
    throw err;
  }
}

export async function ingestEvents(device: DeviceRecord, events: EventItem[], now = new Date()) {
  const latestAllowed = now.getTime() + MAX_FUTURE_MS;
  const valid = events.filter((e) => e.ts.getTime() <= latestAllowed).sort((a, b) => a.ts.getTime() - b.ts.getTime());
  let accepted = 0;
  let duplicates = 0;

  for (const event of valid) {
    if (event.type === 'feed') {
      const dispensedG = event.dispensedG ?? null;
      const created = await recordFeedEvent({
        deviceId: device.deviceId,
        ts: event.ts,
        source: event.source ?? (event.commandId ? 'manual_web' : 'schedule'),
        portionG: event.portionG ?? null,
        dispensedG,
        commandId: event.commandId ?? null,
      });
      if (!created) {
        duplicates++;
        continue;
      }
      if ((dispensedG ?? 0) > 0) await resolveAlert(device.deviceId, 'feed_jam', now);
    } else if (event.type === 'feed_jam') {
      // Ignore a jam from a late upload if the feeder has dispensed successfully since then.
      const fedSince = await FeedEvent.exists({
        deviceId: device.deviceId,
        ts: trusted({ $gt: event.ts }),
        dispensedG: trusted({ $gt: 0 }),
      });
      if (!fedSince) {
        await openAlert(
          device.deviceId,
          'feed_jam',
          'critical',
          event.dispensedG ?? null,
          `The feeder reported a jam at ${formatManilaTime(event.ts)}. Check the dispenser at the cage.`,
          now,
        );
      }
    } else if (event.type === 'boot' && event.firmwareVersion) {
      await Device.updateOne({ _id: device._id }, { $set: { firmwareVersion: event.firmwareVersion } });
    }
    accepted++;
  }
  return { accepted, duplicates, rejected: events.length - valid.length };
}

export async function listFeedEvents(deviceId: string, from: Date | undefined, to: Date | undefined, limit: number) {
  const ts = { ...(from && { $gte: from }), ...(to && { $lte: to }) };
  const filter = from || to ? { deviceId, ts: trusted(ts) } : { deviceId };
  return FeedEvent.find(filter).sort({ ts: -1 }).limit(limit).lean();
}

/** Sweeper step (a): queued commands that were never picked up. */
export async function expireCommands(now = new Date()): Promise<number> {
  const result = await FeedCommand.updateMany(
    { status: 'queued', expiresAt: trusted({ $lte: now }) },
    { $set: { status: 'expired', completedAt: now } },
  );
  return result.modifiedCount;
}

/** Sweeper step (b): delivered commands with no ack by expiresAt + grace. */
export async function markUnconfirmed(now = new Date()): Promise<number> {
  const result = await FeedCommand.updateMany(
    { status: 'delivered', expiresAt: trusted({ $lte: new Date(now.getTime() - ACK_GRACE_MS) }) },
    { $set: { status: 'unconfirmed' } },
  );
  return result.modifiedCount;
}
