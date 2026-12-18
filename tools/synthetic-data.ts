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

const prng = (start: number) => {
  let seed = start;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const random = prng(0x1feed);
const eventRandom = prng(0x5ea5);
const noise = (size: number) => (random() * 2 - 1) * size;
const round = (n: number, digits: number) => Number(n.toFixed(digits));

const dayCount = Math.ceil((to.getTime() - from.getTime()) / (24 * HOUR));
const rains: { start: number; size: number }[] = [];
const dropouts: { start: number; end: number }[] = [];
for (let i = 0; i < dayCount; i++) {
  const dayStart = from.getTime() + i * 24 * HOUR;
  if (eventRandom() < 0.4) {
    rains.push({ start: dayStart + (11 + eventRandom() * 9) * HOUR, size: 0.3 + eventRandom() * 0.7 });
  }
  if (eventRandom() < 0.12) {
    const start = dayStart + eventRandom() * 23 * HOUR;
    dropouts.push({ start, end: start + (10 + eventRandom() * 50) * 60_000 });
  }
}

function rainEffect(t: number): number {
  let total = 0;
  for (const { start, size } of rains) {
    const since = t - start;
    if (since < 0 || since > 24 * HOUR) continue;
    total += size * (since < 0.75 * HOUR ? since / (0.75 * HOUR) : 0.5 ** ((since - 0.75 * HOUR) / (3 * HOUR)));
  }
  return Math.min(total, 1.2);
}

const inDropout = (t: number) => dropouts.some(({ start, end }) => t >= start && t < end);
const seasonal = (t: number) => -0.03 * ((t - from.getTime()) / (24 * HOUR));

const ntuToVolts = (ntu: number) => (5742.3 + Math.sqrt(5742.3 ** 2 - 4 * 1120.4 * (4352.9 + ntu))) / (2 * 1120.4);
const phToVolts = (ph: number) => 2.525 + ((ph - 6.86) * (3.04 - 2.525)) / (4.0 - 6.86);

const readings = [];
let tempDrift = 0;
for (let t = from.getTime(); t <= to.getTime(); t += everyMs) {
  if (inDropout(t)) continue;
  const daily = Math.sin(((manilaHour(t) - 9) / 24) * 2 * Math.PI);
  const rain = rainEffect(t);
  tempDrift = 0.98 * tempDrift + noise(0.03);

  const temperatureC = 29.0 + seasonal(t) + 1.6 * daily - 1.2 * rain + tempDrift + noise(0.04);
  const ph = 7.25 + 0.3 * daily - 0.25 * rain + noise(0.02);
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

const BATCH_SIZE = 500;
const ATTEMPTS = 3;

async function insertBatch(collection: typeof Reading.collection, docs: object[]): Promise<number> {
  let inserted = 0;
  for (let attempt = 1; ; attempt++) {
    try {
      return inserted + (await collection.insertMany(docs, { ordered: false })).insertedCount;
    } catch (err) {
      const e = err as { code?: number; writeErrors?: { code?: number }[]; result?: { insertedCount?: number } };
      const writeErrors = e.writeErrors ?? [];
      const allDuplicates = writeErrors.length > 0 ? writeErrors.every((w) => w.code === 11000) : e.code === 11000;
      if (allDuplicates) return inserted + (e.result?.insertedCount ?? docs.length - writeErrors.length);
      if (attempt >= ATTEMPTS) throw err;
      inserted += e.result?.insertedCount ?? 0;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

async function insertNew(collection: typeof Reading.collection, docs: object[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < docs.length; i += BATCH_SIZE) {
    inserted += await insertBatch(collection, docs.slice(i, i + BATCH_SIZE));
    if (docs.length > BATCH_SIZE) process.stdout.write(`\r${Math.min(i + BATCH_SIZE, docs.length)} / ${docs.length}`);
  }
  if (docs.length > BATCH_SIZE) process.stdout.write('\n');
  return inserted;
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
console.log(`Events:   ${rains.length} rain showers, ${dropouts.length} signal dropouts`);
console.log(`Readings: ${insertedReadings} added, ${readings.length - insertedReadings} already there`);
console.log(`Feedings: ${insertedFeedings} added, ${feedings.length - insertedFeedings} already there`);
console.log('Remove them again with: npm run synthetic -- --delete');
await disconnectDb();
