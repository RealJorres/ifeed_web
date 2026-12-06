import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runSweep } from '../src/jobs/sweeper.ts';
import { Device } from '../src/modules/devices/model.ts';
import { FeedCommand, FeedEvent } from '../src/modules/feed/model.ts';
import { app, clearDb, connectTestDb, createDevice, disconnectTestDb, loginAs } from './helpers.ts';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

const DEVICE = 'ifeed-cage-01';
let key: string;
let staff: string;

beforeEach(async () => {
  await clearDb();
  ({ key } = await createDevice(DEVICE));
  staff = await loginAs('staff');
});

const feed = (portionG: number, cookie = staff) =>
  request(app).post(`/api/devices/${DEVICE}/feed-commands`).set('Cookie', cookie).send({ portionG });
const next = () => request(app).get('/api/device/commands/next').set('X-Device-Key', key);
const ack = (commandId: string, body: object) =>
  request(app).post(`/api/device/commands/${commandId}/ack`).set('X-Device-Key', key).send(body);
const status = async (commandId: string) =>
  (await request(app).get(`/api/feed-commands/${commandId}`).set('Cookie', staff).expect(200)).body.command;

const afterSec = (sec: number) => new Date(Date.now() + sec * 1000);

describe('feed command lifecycle', () => {
  it('goes queued → delivered → executed and records a feed event', async () => {
    const created = await feed(500).expect(201);
    const { commandId } = created.body.command;
    expect(created.body.command.status).toBe('queued');

    const delivered = await next().expect(200);
    expect(delivered.body).toEqual({ commandId, portionG: 500, expiresAt: expect.any(Number) });
    expect((await status(commandId)).status).toBe('delivered');
    await next().expect(204);

    const acked = await ack(commandId, { status: 'executed', dispensedG: 148 }).expect(200);
    expect(acked.body).toEqual({ commandId, status: 'executed' });

    const final = await status(commandId);
    expect(final).toMatchObject({ status: 'executed', result: { dispensedG: 148, error: null } });
    const event = await FeedEvent.findOne({ commandId }).lean();
    expect(event).toMatchObject({ source: 'manual_web', portionG: 500, dispensedG: 148 });
  });

  it('records a failure with the device error', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await next().expect(200);
    await ack(commandId, { status: 'failed', dispensedG: 0, error: 'Motor stalled' }).expect(200);
    expect(await status(commandId)).toMatchObject({ status: 'failed', result: { error: 'Motor stalled' } });
    expect(await FeedEvent.countDocuments()).toBe(0);
  });

  it('expires a queued command that was never picked up', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await runSweep(afterSec(121));
    expect((await status(commandId)).status).toBe('expired');
    await next().expect(204);
  });

  it('does not deliver a command past its expiry even before the sweeper runs', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await FeedCommand.updateOne({ commandId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await next().expect(204);
    // Reported as expired right away, and it no longer blocks a new feed.
    expect((await status(commandId)).status).toBe('expired');
    await feed(500).expect(201);
  });

  it('marks a delivered command without an ack as unconfirmed only after the grace period', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await next().expect(200);

    await runSweep(afterSec(150)); // past expiresAt (120 s) but inside the 60 s grace
    expect((await status(commandId)).status).toBe('delivered');

    await runSweep(afterSec(181));
    expect((await status(commandId)).status).toBe('unconfirmed');
  });

  it('applies a late ack to an unconfirmed command (the truth wins)', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await next().expect(200);
    await runSweep(afterSec(181));
    expect((await status(commandId)).status).toBe('unconfirmed');

    await ack(commandId, { status: 'executed', dispensedG: 151 }).expect(200);
    expect(await status(commandId)).toMatchObject({ status: 'executed', result: { dispensedG: 151 } });
    expect(await FeedEvent.countDocuments({ commandId })).toBe(1);
  });

  it('treats repeated acks as no-ops', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await next().expect(200);
    await ack(commandId, { status: 'executed', dispensedG: 148 }).expect(200);
    const before = await FeedCommand.findOne({ commandId }).lean();

    const repeat = await ack(commandId, { status: 'failed', error: 'late duplicate' }).expect(200);
    expect(repeat.body).toEqual({ commandId, status: 'executed' });
    const after = await FeedCommand.findOne({ commandId }).lean();
    expect(after).toEqual(before);
    expect(await FeedEvent.countDocuments({ commandId })).toBe(1);
  });

  it('rejects acks for commands that were never delivered or belong to another device', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await ack(commandId, { status: 'executed' }).expect(409);

    const other = await createDevice('ifeed-cage-02');
    await request(app)
      .post(`/api/device/commands/${commandId}/ack`)
      .set('X-Device-Key', other.key)
      .send({ status: 'executed' })
      .expect(404);
  });

  it('does not duplicate the feed event when the device also reports it', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await next().expect(200);
    await ack(commandId, { status: 'executed', dispensedG: 148 }).expect(200);
    const res = await request(app)
      .post('/api/device/events')
      .set('X-Device-Key', key)
      .send({ events: [{ ts: Math.floor(Date.now() / 1000), type: 'feed', commandId, portionG: 500, dispensedG: 148 }] })
      .expect(200);
    expect(res.body.duplicates).toBe(1);
    expect(await FeedEvent.countDocuments()).toBe(1);
  });
});

describe('feed command rules', () => {
  it('allows only one queued or delivered command per device', async () => {
    await feed(500).expect(201);
    const blocked = await feed(500).expect(409);
    expect(blocked.body).toMatchObject({ code: 'pending', error: expect.stringMatching(/in progress/) });

    await next().expect(200);
    expect((await feed(500).expect(409)).body.code).toBe('pending');
  });

  it('enforces the one-pending rule under concurrent requests', async () => {
    const results = await Promise.all([feed(500), feed(500), feed(500), feed(500)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
  });

  it('enforces the cooldown after a manual feed', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await next().expect(200);
    await ack(commandId, { status: 'executed', dispensedG: 150 }).expect(200);

    const blocked = await feed(500).expect(409);
    expect(blocked.body).toMatchObject({ code: 'cooldown', error: expect.stringMatching(/feed again at/) });

    await FeedEvent.updateMany({}, { $set: { ts: new Date(Date.now() - 16 * 60_000) } });
    await feed(500).expect(201);
  });

  it('counts a manual button feed toward the cooldown', async () => {
    await request(app)
      .post('/api/device/events')
      .set('X-Device-Key', key)
      .send({
        events: [{ ts: Math.floor(Date.now() / 1000) - 60, type: 'feed', source: 'manual_button', portionG: 100, dispensedG: 100 }],
      })
      .expect(200);
    expect((await feed(500).expect(409)).body.code).toBe('cooldown');
  });

  it('allows feeding again right after a failed command that dispensed nothing', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await next().expect(200);
    await ack(commandId, { status: 'failed', dispensedG: 0, error: 'Motor stalled' }).expect(200);
    await feed(500).expect(201);
  });

  it('counts an unconfirmed command toward the cooldown', async () => {
    const { commandId } = (await feed(500).expect(201)).body.command;
    await next().expect(200);
    await FeedCommand.updateOne({ commandId }, { $set: { status: 'unconfirmed' } });
    expect((await feed(500).expect(409)).body.code).toBe('cooldown');
  });

  it('rejects an offline device', async () => {
    await Device.updateOne({ deviceId: DEVICE }, { $set: { lastSeenAt: new Date(Date.now() - 6 * 60_000) } });
    const res = await feed(500).expect(409);
    expect(res.body).toMatchObject({ code: 'offline', error: expect.stringMatching(/offline/) });
  });

  it('checks portion limits first, then online, then pending, then cooldown', async () => {
    await Device.updateOne({ deviceId: DEVICE }, { $set: { lastSeenAt: new Date(Date.now() - 6 * 60_000) } });
    expect((await feed(5).expect(409)).body.code).toBe('portion');
    expect((await feed(3001).expect(409)).body.code).toBe('portion');
    expect((await feed(500).expect(409)).body.code).toBe('offline');
  });

  it('accepts the largest preset portion (3 kg)', async () => {
    await feed(3000).expect(201);
  });

  it('rejects any amount that is not a preset, even within the limits', async () => {
    const res = await feed(750).expect(409);
    expect(res.body).toMatchObject({ code: 'portion', error: 'Choose one of these portions: 500 g, 1 kg, 2 kg, 3 kg.' });
  });

  it('narrows the presets to the device limits', async () => {
    await Device.updateOne({ deviceId: DEVICE }, { $set: { 'settings.portionMaxG': 1000 } });
    const list = await request(app).get('/api/devices').set('Cookie', staff).expect(200);
    expect(list.body.devices[0].feedPortionsG).toEqual([500, 1000]);
    expect((await feed(2000).expect(409)).body.code).toBe('portion');
    await feed(1000).expect(201);
  });

  it('reports availability on the device list', async () => {
    const before = await request(app).get('/api/devices').set('Cookie', staff).expect(200);
    expect(before.body.devices[0].feed).toMatchObject({ available: true, code: null });

    const { commandId } = (await feed(500).expect(201)).body.command;
    const after = await request(app).get('/api/devices').set('Cookie', staff).expect(200);
    expect(after.body.devices[0].feed).toMatchObject({ available: false, code: 'pending', pendingCommandId: commandId });
  });
});
