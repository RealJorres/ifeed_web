import { z } from 'zod';

/** Device timestamps are Unix seconds (UTC) from the DS3231 RTC. */
export const deviceTs = z
  .number()
  .int()
  .min(0)
  .transform((sec) => new Date(sec * 1000));

/**
 * A sensor value. Values outside the physical range (e.g. DS18B20 reporting
 * -127 on a fault) are stored as null instead of rejecting the batch, so one
 * bad sensor can never wedge the base node's upload buffer.
 */
const sensor = (min: number, max: number) =>
  z
    .number()
    .nullable()
    .optional()
    .transform((v) => (v === null || v === undefined || v < min || v > max ? null : v));

export const readingItem = z.strictObject({
  ts: deviceTs,
  temperatureC: sensor(-55, 125),
  turbidityV: sensor(0, 5),
  turbidityNtu: sensor(0, 4000),
  ph: sensor(0, 14),
  phV: sensor(0, 5),
  feedLevelPct: sensor(0, 100),
  batteryV: sensor(0, 30),
  rssi: sensor(-200, 0),
  snr: sensor(-50, 50),
});
export type ReadingItem = z.infer<typeof readingItem>;

export const readingsBody = z.strictObject({
  readings: z.array(readingItem).min(1).max(200),
});
export type ReadingsBody = z.infer<typeof readingsBody>;

const isoDate = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const MAX_RANGE_MS = 366 * 24 * 3600 * 1000;

/** ?from&to as ISO 8601. Defaults to the last 24 hours. */
export const rangeQuery = z
  .strictObject({ from: isoDate.optional(), to: isoDate.optional() })
  .transform(({ from, to }) => {
    const end = to ?? new Date();
    return { from: from ?? new Date(end.getTime() - 24 * 3600 * 1000), to: end };
  })
  .refine(({ from, to }) => from < to, { message: '"from" must be before "to"' })
  .refine(({ from, to }) => to.getTime() - from.getTime() <= MAX_RANGE_MS, { message: 'Range is limited to 366 days' });
export type RangeQuery = z.infer<typeof rangeQuery>;
