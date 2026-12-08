import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Alert } from '../src/modules/alerts/model.ts';
import { Device } from '../src/modules/devices/model.ts';
import { FeedEvent } from '../src/modules/feed/model.ts';
import { Reading } from '../src/modules/readings/model.ts';
import { runSweep } from '../src/jobs/sweeper.ts';
import { backfillDeviceDefaults } from '../src/modules/devices/service.ts';
import { app, clearDb, connectTestDb, createDevice, disconnectTestDb, reading, unix } from './helpers.ts';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

let key: string;
beforeEach(async () => {
  await clearDb();
  ({ key } = await createDevice());
});

const postReadings = (readings: unknown[]) =>
  request(app).post('/api/device/readings').set('X-Device-Key', key).send({ readings });

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

describe('POST /api/device/readings', () => {
  it('stores a batch and skips duplicates on re-send', async () => {
    const batch = [reading(minutesAgo(3)), reading(minutesAgo(2)), reading(minutesAgo(1))];

    const first = await postReadings(batch).expect(200);
    expect(first.body).toEqual({ accepted: 3, duplicates: 0, rejected: 0 });

    const again = await postReadings(batch).expect(200);
    expect(again.body).toEqual({ accepted: 0, duplicates: 3, rejected: 0 });
    expect(await Reading.countDocuments()).toBe(3);
  });

  it('accepts a partially overlapping batch', async () => {
    await postReadings([reading(minutesAgo(2))]).expect(200);
    const res = await postReadings([reading(minutesAgo(2)), reading(minutesAgo(1))]).expect(200);
    expect(res.body).toEqual({ accepted: 1, duplicates: 1, rejected: 0 });
    expect(await Reading.countDocuments()).toBe(2);
  });

  it('rejects readings more than 5 minutes in the future but keeps the rest', async () => {
    const res = await postReadings([
      reading(new Date(Date.now() + 10 * 60_000)),
      reading(new Date(Date.now() + 60_000)),
      reading(minutesAgo(1)),
    ]).expect(200);
    expect(res.body).toEqual({ accepted: 2, duplicates: 0, rejected: 1 });
  });

  it('accepts very old (late) readings', async () => {
    const res = await postReadings([reading(new Date(Date.now() - 3 * 24 * 3600_000))]).expect(200);
    expect(res.body.accepted).toBe(1);
  });

  it('stores out-of-range sensor values as null instead of failing the batch', async () => {
    await postReadings([reading(minutesAgo(1), { temperatureC: -127, ph: 15 })]).expect(200);
    const stored = await Reading.findOne().lean();
    expect(stored?.temperatureC).toBeNull();
    expect(stored?.ph).toBeNull();
    expect(stored).toMatchObject({ turbidityNtu: 20, phV: 2.7 });
  });

  it('rejects malformed bodies and unknown keys', async () => {
    await postReadings([]).expect(400);
    await postReadings([{ ...reading(minutesAgo(1)), extra: 1 }]).expect(400);
    await postReadings(Array.from({ length: 201 }, (_, i) => reading(minutesAgo(i + 1)))).expect(400);
  });

  it('updates lastSeenAt', async () => {
    await Device.updateOne({}, { $set: { lastSeenAt: minutesAgo(60) } });
    await postReadings([reading(minutesAgo(1))]).expect(200);
    const device = await Device.findOne().lean();
    expect(Date.now() - (device?.lastSeenAt?.getTime() ?? 0)).toBeLessThan(5_000);
  });
});

describe('threshold alerts', () => {
  it('opens one alert per type and auto-resolves when the condition clears', async () => {
    await postReadings([reading(minutesAgo(3), { temperatureC: 33.5, feedLevelPct: 10 })]).expect(200);
    await postReadings([reading(minutesAgo(2), { temperatureC: 34 })]).expect(200);

    const open = await Alert.find({ status: 'open' }).lean();
    expect(open.map((a) => a.type).sort()).toEqual(['temp_high']);
    // feed_low cleared on the second reading (70%).
    expect(await Alert.countDocuments({ type: 'feed_low', status: 'resolved' })).toBe(1);
    expect(open[0]?.severity).toBe('critical');

    await postReadings([reading(minutesAgo(1), { temperatureC: 29 })]).expect(200);
    expect(await Alert.countDocuments({ status: 'open' })).toBe(0);
    const resolved = await Alert.findOne({ type: 'temp_high' }).lean();
    expect(resolved?.status).toBe('resolved');
    expect(resolved?.resolvedAt).toBeInstanceOf(Date);
  });

  it('does not flap: a value hovering at the limit keeps the alert open until it clears the margin', async () => {
    await postReadings([reading(minutesAgo(5), { batteryV: 11.99 })]).expect(200);
    await postReadings([reading(minutesAgo(4), { batteryV: 12.01 })]).expect(200);
    await postReadings([reading(minutesAgo(3), { batteryV: 11.98 })]).expect(200);
    await postReadings([reading(minutesAgo(2), { batteryV: 12.19 })]).expect(200);
    const alerts = await Alert.find({ type: 'battery_low' }).lean();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.status).toBe('open');

    await postReadings([reading(minutesAgo(1), { batteryV: 12.2 })]).expect(200);
    expect((await Alert.findOne({ type: 'battery_low' }).lean())?.status).toBe('resolved');
  });

  it('applies the margin to upper limits too', async () => {
    await postReadings([reading(minutesAgo(3), { temperatureC: 32.2 })]).expect(200);
    await postReadings([reading(minutesAgo(2), { temperatureC: 31.8 })]).expect(200);
    expect((await Alert.findOne({ type: 'temp_high' }).lean())?.status).toBe('open');
    await postReadings([reading(minutesAgo(1), { temperatureC: 31.5 })]).expect(200);
    expect((await Alert.findOne({ type: 'temp_high' }).lean())?.status).toBe('resolved');
  });

  it('keeps an acknowledged alert acknowledged (no duplicate) while the condition persists', async () => {
    await postReadings([reading(minutesAgo(3), { batteryV: 11.2 })]).expect(200);
    await Alert.updateOne({ type: 'battery_low' }, { $set: { status: 'acknowledged' } });
    await postReadings([reading(minutesAgo(2), { batteryV: 11.1 })]).expect(200);
    expect(await Alert.countDocuments({ type: 'battery_low' })).toBe(1);
    expect((await Alert.findOne({ type: 'battery_low' }).lean())?.status).toBe('acknowledged');
  });

  it('evaluates only the newest reading, so a late old breach does not open an alert', async () => {
    await postReadings([reading(minutesAgo(1))]).expect(200);
    await postReadings([reading(minutesAgo(30), { temperatureC: 35 })]).expect(200);
    expect(await Alert.countDocuments()).toBe(0);
  });

  it('ignores turbidity until an NTU limit is set', async () => {
    await postReadings([reading(minutesAgo(3), { turbidityNtu: 900 })]).expect(200);
    expect(await Alert.countDocuments({ type: 'turbidity' })).toBe(0);

    await Device.updateOne({}, { $set: { 'settings.turbidityAlertAboveNtu': 500 } });
    await postReadings([reading(minutesAgo(2), { turbidityNtu: 900 })]).expect(200);
    expect(await Alert.countDocuments({ type: 'turbidity', status: 'open' })).toBe(1);

    // Inside the 10 NTU margin: stays open. Clear of it: resolves.
    await postReadings([reading(minutesAgo(1.5), { turbidityNtu: 495 })]).expect(200);
    expect(await Alert.countDocuments({ type: 'turbidity', status: 'open' })).toBe(1);
    await postReadings([reading(minutesAgo(1), { turbidityNtu: 480 })]).expect(200);
    expect(await Alert.countDocuments({ type: 'turbidity', status: 'resolved' })).toBe(1);
  });

  it('opens pH alerts outside 6.5–8.5 and resolves them 0.2 back inside', async () => {
    await postReadings([reading(minutesAgo(4), { ph: 6.2 })]).expect(200);
    expect(await Alert.findOne({ type: 'ph_low' }).lean()).toMatchObject({ status: 'open', severity: 'warning' });
    await postReadings([reading(minutesAgo(3), { ph: 6.6 })]).expect(200);
    expect((await Alert.findOne({ type: 'ph_low' }).lean())?.status).toBe('open');
    await postReadings([reading(minutesAgo(2), { ph: 6.8 })]).expect(200);
    expect((await Alert.findOne({ type: 'ph_low' }).lean())?.status).toBe('resolved');

    await postReadings([reading(minutesAgo(1), { ph: 9.1 })]).expect(200);
    expect(await Alert.countDocuments({ type: 'ph_high', status: 'open' })).toBe(1);
  });

  it('remembers which sensors the device has, so unfitted ones stay hidden', async () => {
    // Like the real field node: no feed level or battery sensor.
    await postReadings([reading(minutesAgo(2), { feedLevelPct: null, batteryV: null })]).expect(200);
    expect((await Device.findOne().lean())?.sensors.sort()).toEqual(
      ['ph', 'phV', 'temperatureC', 'turbidityNtu', 'turbidityV'],
    );
    await postReadings([reading(minutesAgo(1))]).expect(200);
    expect((await Device.findOne().lean())?.sensors).toContain('batteryV');
  });

  it('a heartbeat keeps the device online without uploading anything', async () => {
    await Device.updateOne({}, { $set: { lastSeenAt: minutesAgo(10) } });
    await runSweep();
    await request(app).get('/api/device/ping').set('X-Device-Key', key).expect(204);
    expect((await Device.findOne().lean())!.lastSeenAt!.getTime()).toBeGreaterThan(Date.now() - 5000);
    expect(await Alert.countDocuments({ type: 'device_offline', status: 'resolved' })).toBe(1);
    await request(app).get('/api/device/ping').expect(401);
  });

  it('opens device_offline from the sweeper and resolves it when the device reports again', async () => {
    await Device.updateOne({}, { $set: { lastSeenAt: minutesAgo(10) } });
    await runSweep();
    expect(await Alert.countDocuments({ type: 'device_offline', status: 'open' })).toBe(1);
    await runSweep();
    expect(await Alert.countDocuments({ type: 'device_offline' })).toBe(1);

    await postReadings([reading(minutesAgo(1))]).expect(200);
    expect(await Alert.countDocuments({ type: 'device_offline', status: 'resolved' })).toBe(1);
  });
});

describe('POST /api/device/events', () => {
  const postEvents = (events: unknown[]) =>
    request(app).post('/api/device/events').set('X-Device-Key', key).send({ events });

  it('records scheduled feeds once', async () => {
    const event = { ts: unix(minutesAgo(5)), type: 'feed', source: 'schedule', portionG: 200, dispensedG: 196 };
    expect((await postEvents([event]).expect(200)).body).toEqual({ accepted: 1, duplicates: 0, rejected: 0 });
    expect((await postEvents([event]).expect(200)).body).toEqual({ accepted: 0, duplicates: 1, rejected: 0 });
    expect(await FeedEvent.countDocuments()).toBe(1);
  });

  it('opens a critical jam alert, cleared by the next successful feed', async () => {
    await postEvents([{ ts: unix(minutesAgo(5)), type: 'feed_jam', portionG: 200, dispensedG: 20 }]).expect(200);
    const jam = await Alert.findOne({ type: 'feed_jam' }).lean();
    expect(jam).toMatchObject({ status: 'open', severity: 'critical' });

    await postEvents([{ ts: unix(minutesAgo(1)), type: 'feed', portionG: 200, dispensedG: 199 }]).expect(200);
    expect((await Alert.findOne({ type: 'feed_jam' }).lean())?.status).toBe('resolved');
  });

  it('records the firmware version from a boot event', async () => {
    await postEvents([{ ts: unix(minutesAgo(1)), type: 'boot', firmwareVersion: '1.4.2' }]).expect(200);
    expect((await Device.findOne().lean())?.firmwareVersion).toBe('1.4.2');
  });
});

describe('backfillDeviceDefaults', () => {
  it('gives devices saved before pH and NTU settings existed their defaults', async () => {
    await Device.collection.updateOne(
      {},
      { $unset: { 'settings.phMin': 1, 'settings.turbidityAlertAboveNtu': 1, sensors: 1 }, $set: { 'settings.turbidityAlertBelowV': 2 } },
    );
    await backfillDeviceDefaults();
    const device = await Device.collection.findOne({});
    expect(device?.settings).toMatchObject({ phMin: 6.5, turbidityAlertAboveNtu: null });
    expect(device?.settings).not.toHaveProperty('turbidityAlertBelowV');
    expect(device?.sensors).toEqual([]);
  });
});
