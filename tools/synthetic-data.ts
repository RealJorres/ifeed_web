/**
 * Fills a date range with realistic synthetic readings and scheduled feedings, for demos and testing charts.
 *
 *   npm run synthetic -- --from 2026-12-07 --to 2026-12-08    fill those Philippine days (up to now)
 *   npm run synthetic -- --delete                             remove every synthetic record again
 *
 * Options: --every <seconds> between readings (default 60), --device <id> (default SEED_DEVICE_ID).
 * Writes straight to MONGODB_URI from ../.env, so check which database that is before running it.
 *
 * Every record it writes carries `synthetic: true` (a field the app ignores), so --delete removes exactly
 * these and never real device data. Re-running the same range is safe: existing timestamps are skipped.
 * The data follows the real field node: water temperature, pH (+ probe volts), turbidity (volts + NTU),
 * with LoRa RSSI/SNR. It includes a rain shower on the first afternoon and a 40-minute LoRa dropout.
 */
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { connectDb, disconnectDb } from '../server/src/db.ts';
import { Device } from '../server/src/modules/devices/model.ts';
import { FeedEvent } from '../server/src/modules/feed/model.ts';
import { Reading } from '../server/src/modules/readings/model.ts';

const env = z
  .object({
    MONGODB_URI: z.string().min(1),
    SEED_DEVICE_ID: z.string().default('ifeed-cage-01'),
  })
  .parse(process.env);

const { values: args } = parseArgs({
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    every: { type: 'string', default: '60' },
    device: { type: 'string', default: env.SEED_DEVICE_ID },
    delete: { type: 'boolean', default: false },
  },
});

const MANILA_OFFSET_MS = 8 * 3600_000;
const HOUR = 3600_000;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');
/** Midnight at the start of a Philippine calendar day, as a UTC Date. */
const manilaMidnight = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - MANILA_OFFSET_MS);
const manilaHour = (t: number) => (((t + MANILA_OFFSET_MS) / HOUR) % 24 + 24) % 24;

const deviceId = args.device;
const host = env.MONGODB_URI.replace(/^mongodb(\+srv)?:\/\/([^@]*@)?/, '').split(/[/?]/)[0];

await connectDb(env.MONGODB_URI);
if (!(await Device.exists({ deviceId }))) {
  console.error(`No device "${deviceId}" in this database. Run npm run seed first, or pass --device.`);
  await disconnectDb();
  process.exit(1);
}

if (args.delete) {
  const readings = await Reading.collection.deleteMany({ deviceId, synthetic: true });
  const feeds = await FeedEvent.collection.deleteMany({ deviceId, synthetic: true });
  console.log(`Deleted ${readings.deletedCount} synthetic readings and ${feeds.deletedCount} synthetic feedings from ${host}.`);
  await disconnectDb();
  process.exit(0);
}

const from = manilaMidnight(day.parse(args.from));
const to = new Date(Math.min(manilaMidnight(day.parse(args.to)).getTime() + 24 * HOUR - 1, Date.now()));
const everyMs = z.coerce.number().int().min(10).max(3600).parse(args.every) * 1000;
if (from >= to) {
  console.error('Nothing to do: --from must be before --to, and not in the future.');
  await disconnectDb();
  process.exit(1);
}

// Deterministic randomness, so re-running a range produces the same values (and only skips duplicates).
let seed = 0x1feed;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const noise = (size: number) => (random() * 2 - 1) * size;
const round = (n: number, digits: number) => Number(n.toFixed(digits));

// Scenario: rain from 14:00 on the first afternoon, and a LoRa dropout 02:10–02:50 on the second night.
const rainStart = from.getTime() + 14 * HOUR;
const dropoutStart = from.getTime() + 24 * HOUR + 2 * HOUR + 10 * 60_000;
const dropoutEnd = dropoutStart + 40 * 60_000;

/** 0 before the rain, rising to 1 over 45 min, then washing out with a ~3 h half-life. */
function rainEffect(t: number): number {
  const since = t - rainStart;
  if (since < 0) return 0;
  if (since < 0.75 * HOUR) return since / (0.75 * HOUR);
  return 0.5 ** ((since - 0.75 * HOUR) / (3 * HOUR));
}

// Inverse of the field node's DFRobot curve (NTU = -1120.4v² + 5742.3v - 4352.9, for 2.5–4.2 V).
const ntuToVolts = (ntu: number) => (5742.3 + Math.sqrt(5742.3 ** 2 - 4 * 1120.4 * (4352.9 + ntu))) / (2 * 1120.4);
// Inverse of the field node's pH line through its two buffer points (6.86 @ 2.525 V, 4.00 @ 3.040 V).
const phToVolts = (ph: number) => 2.525 + ((ph - 6.86) * (3.04 - 2.525)) / (4.0 - 6.86);

const readings = [];
let tempDrift = 0;
for (let t = from.getTime(); t <= to.getTime(); t += everyMs) {
  if (t >= dropoutStart && t < dropoutEnd) continue; // LoRa link down: nothing reached the base node
  const daily = Math.sin(((manilaHour(t) - 9) / 24) * 2 * Math.PI); // warmest mid-afternoon
  const rain = rainEffect(t);
  tempDrift = 0.98 * tempDrift + noise(0.03);

  const temperatureC = 28.6 + 1.6 * daily - 1.2 * rain + tempDrift + noise(0.04);
  const ph = 7.25 + 0.3 * daily - 0.25 * rain + noise(0.02); // photosynthesis lifts pH by day
  const ntu = Math.max(0, 18 + 6 * Math.sin(t / (5 * HOUR)) + 430 * rain + noise(4));

  readings.push({
    deviceId,
    ts: new Date(t),
    receivedAt: new Date(t + 2000),
    temperatureC: round(temperatureC, 2),
    turbidityV: round(ntuToVolts(ntu), 3),
    turbidityNtu: Math.round(ntu),
    ph: round(ph, 2),
    phV: round(phToVolts(ph), 3),
    feedLevelPct: null,
    batteryV: null,
    rssi: Math.round(-100 + noise(4) - 3 * rain),
    snr: round(6 + noise(2) - 2 * rain, 1),
    synthetic: true,
  });
}

const feedings = [];
for (let d = from.getTime(); d <= to.getTime(); d += 24 * HOUR) {
  for (const hour of [7, 11, 16]) {
    const t = d + hour * HOUR;
    if (t < from.getTime() || t > to.getTime()) continue;
    feedings.push({
      deviceId,
      ts: new Date(t),
      source: 'schedule',
      portionG: 1000,
      dispensedG: Math.round(1000 * (0.96 + random() * 0.05)),
      commandId: null,
      synthetic: true,
    });
  }
}

/** Inserts, skipping records that already exist (same timestamp); returns how many were new. */
async function insertNew(collection: typeof Reading.collection, docs: object[]): Promise<number> {
  if (docs.length === 0) return 0;
  try {
    return (await collection.insertMany(docs, { ordered: false })).insertedCount;
  } catch (err) {
    const e = err as { code?: number; writeErrors?: { code?: number }[]; result?: { insertedCount?: number } };
    const allDuplicates = (e.writeErrors ?? []).every((w) => w.code === 11000) || e.code === 11000;
    if (!allDuplicates) throw err;
    return e.result?.insertedCount ?? docs.length - (e.writeErrors?.length ?? 0);
  }
}

const insertedReadings = await insertNew(Reading.collection, readings);
const insertedFeedings = await insertNew(FeedEvent.collection, feedings);
await Device.updateOne(
  { deviceId },
  { $addToSet: { sensors: { $each: ['temperatureC', 'turbidityV', 'turbidityNtu', 'ph', 'phV'] } } },
);

const fmt = (d: Date) => new Date(d.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
console.log(`Database: ${host}, device ${deviceId}`);
console.log(`Range:    ${fmt(from)} – ${fmt(to)} Philippine time, every ${everyMs / 1000} s`);
console.log(`Readings: ${insertedReadings} added, ${readings.length - insertedReadings} already there`);
console.log(`Feedings: ${insertedFeedings} added, ${feedings.length - insertedFeedings} already there`);
console.log('Remove them again with: npm run synthetic -- --delete');
await disconnectDb();
