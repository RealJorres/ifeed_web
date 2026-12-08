import { once } from 'node:events';
import type { Response } from 'express';
import { trusted } from '../../db.ts';
import { evaluateReading } from '../alerts/service.ts';
import { Device, type DeviceRecord } from '../devices/model.ts';
import { Reading, type ReadingRecord } from './model.ts';
import type { ReadingItem } from './schemas.ts';

/** Sensor fields tracked in Device.sensors, so the UI can leave out sensors a device doesn't have. */
export const SENSOR_FIELDS = ['temperatureC', 'turbidityV', 'turbidityNtu', 'ph', 'phV', 'feedLevelPct', 'batteryV'] as const;

/** Readings more than this far ahead of server time are rejected (bad RTC). */
export const MAX_FUTURE_MS = 5 * 60 * 1000;
const MAX_POINTS = 500;

export async function ingestReadings(device: DeviceRecord, items: ReadingItem[], now = new Date()) {
  const latestAllowed = now.getTime() + MAX_FUTURE_MS;
  const docs = items
    .filter((item) => item.ts.getTime() <= latestAllowed)
    .map((item) => ({ ...item, deviceId: device.deviceId, receivedAt: now }));
  const rejected = items.length - docs.length;

  let duplicates = 0;
  if (docs.length > 0) {
    try {
      await Reading.insertMany(docs, { ordered: false });
    } catch (err) {
      duplicates = countDuplicateErrors(err);
    }
  }
  const accepted = docs.length - duplicates;

  const newSensors = SENSOR_FIELDS.filter(
    (field) => !device.sensors.includes(field) && docs.some((doc) => doc[field] !== null),
  );
  if (newSensors.length > 0) {
    await Device.updateOne(
      { deviceId: device.deviceId },
      { $addToSet: { sensors: { $each: newSensors } } },
    );
  }

  if (accepted > 0) {
    // Late batches are normal, so judge alerts on the newest reading we hold, not the newest in this batch.
    const latest = await latestReading(device.deviceId);
    if (latest) await evaluateReading(device.deviceId, latest, device.settings);
  }
  return { accepted, duplicates, rejected };
}

/** Number of duplicate-key failures from an unordered insertMany; rethrows anything else. */
function countDuplicateErrors(err: unknown): number {
  const writeErrors = (err as { writeErrors?: unknown }).writeErrors;
  const list = Array.isArray(writeErrors) ? writeErrors : writeErrors ? [writeErrors] : [];
  // Mongoose re-spreads driver WriteErrors, which drops the `code` getter but keeps `err.code`.
  const codeOf = (e: unknown) => {
    const writeError = e as { code?: number; err?: { code?: number } };
    return writeError.code ?? writeError.err?.code;
  };
  const allDuplicates = list.length > 0 && list.every((e) => codeOf(e) === 11000);
  if (!allDuplicates) throw err;
  return list.length;
}

export function latestReading(deviceId: string): Promise<ReadingRecord | null> {
  return Reading.findOne({ deviceId }).sort({ ts: -1 }).lean<ReadingRecord>();
}

/** Averages readings into $dateTrunc buckets sized so the result never exceeds ~500 points. */
export async function downsampleReadings(deviceId: string, from: Date, to: Date) {
  const spanMin = (to.getTime() - from.getTime()) / 60_000;
  const bucketMin = Math.max(1, Math.ceil(spanMin / MAX_POINTS));
  const points = await Reading.aggregate<{
    ts: Date;
    temperatureC: number | null;
    ph: number | null;
    turbidityNtu: number | null;
    feedLevelPct: number | null;
    batteryV: number | null;
  }>([
    { $match: { deviceId, ts: { $gte: from, $lte: to } } },
    {
      $group: {
        _id: { $dateTrunc: { date: '$ts', unit: 'minute', binSize: bucketMin, timezone: 'UTC' } },
        temperatureC: { $avg: '$temperatureC' },
        ph: { $avg: '$ph' },
        turbidityNtu: { $avg: '$turbidityNtu' },
        feedLevelPct: { $avg: '$feedLevelPct' },
        batteryV: { $avg: '$batteryV' },
      },
    },
    { $sort: { _id: 1 } },
    { $limit: MAX_POINTS + 1 },
    { $project: { _id: 0, ts: '$_id', temperatureC: 1, ph: 1, turbidityNtu: 1, feedLevelPct: 1, batteryV: 1 } },
  ]);
  return { bucketMin, points };
}

const CSV_COLUMNS = [
  'ts',
  'receivedAt',
  'temperatureC',
  'turbidityV',
  'turbidityNtu',
  'ph',
  'phV',
  'feedLevelPct',
  'batteryV',
  'rssi',
  'snr',
] as const;

/** Streams raw readings as CSV (timestamps in ISO 8601 UTC). */
export async function streamReadingsCsv(res: Response, deviceId: string, from: Date, to: Date) {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${deviceId}_${day(from)}_${day(to)}.csv"`);
  res.setHeader('Cache-Control', 'no-store');
  res.write(`${CSV_COLUMNS.join(',')}\n`);

  const cursor = Reading.find({ deviceId, ts: trusted({ $gte: from, $lte: to }) })
    .sort({ ts: 1 })
    .lean<ReadingRecord[]>()
    .cursor();
  for await (const r of cursor) {
    const row = CSV_COLUMNS.map((col) => {
      const value = (r as unknown as Record<string, unknown>)[col];
      return value instanceof Date ? value.toISOString() : (value ?? '');
    });
    if (!res.write(`${row.join(',')}\n`)) await once(res, 'drain');
  }
  res.end();
}
