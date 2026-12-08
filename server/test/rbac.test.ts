import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { env } from '../src/config/env.ts';
import { DEFAULT_SETTINGS } from '../src/modules/devices/model.ts';
import { User } from '../src/modules/users/model.ts';
import {
  app,
  clearDb,
  connectTestDb,
  createDevice,
  createUser,
  disconnectTestDb,
  loginAs,
  reading,
  sessionCookie,
} from './helpers.ts';

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

const DEVICE = 'ifeed-cage-01';
let key: string;
let admin: string;
let staff: string;
let tech: string;

beforeEach(async () => {
  await clearDb();
  ({ key } = await createDevice(DEVICE));
  [admin, staff, tech] = await Promise.all([loginAs('admin'), loginAs('staff'), loginAs('technician')]);
});

describe('roles', () => {
  it('only admin can change settings', async () => {
    const body = { ...DEFAULT_SETTINGS, tempMaxC: 31 };
    await request(app).put(`/api/devices/${DEVICE}/settings`).set('Cookie', staff).send(body).expect(403);
    await request(app).put(`/api/devices/${DEVICE}/settings`).set('Cookie', tech).send(body).expect(403);
    const res = await request(app).put(`/api/devices/${DEVICE}/settings`).set('Cookie', admin).send(body).expect(200);
    expect(res.body.settings.tempMaxC).toBe(31);
    // Everyone can read them.
    await request(app).get(`/api/devices/${DEVICE}/settings`).set('Cookie', staff).expect(200);
  });

  it('rejects invalid or unknown settings fields', async () => {
    const put = (body: object) => request(app).put(`/api/devices/${DEVICE}/settings`).set('Cookie', admin).send(body);
    await put({ ...DEFAULT_SETTINGS, tempMinC: 33 }).expect(400);
    await put({ ...DEFAULT_SETTINGS, surprise: true }).expect(400);
    await put({ tempMaxC: 30 }).expect(400);
  });

  it('technician cannot feed; staff and admin can', async () => {
    const res = await request(app)
      .post(`/api/devices/${DEVICE}/feed-commands`)
      .set('Cookie', tech)
      .send({ portionG: 500 })
      .expect(403);
    expect(res.body.error).toBeTruthy();
    await request(app).post(`/api/devices/${DEVICE}/feed-commands`).set('Cookie', staff).send({ portionG: 500 }).expect(201);
  });

  it('CSV export is for admin and technician only', async () => {
    await request(app).post('/api/device/readings').set('X-Device-Key', key).send({ readings: [reading(new Date())] });
    await request(app).get(`/api/devices/${DEVICE}/readings.csv`).set('Cookie', staff).expect(403);
    const csv = await request(app).get(`/api/devices/${DEVICE}/readings.csv`).set('Cookie', tech).expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\n')[0]).toBe('ts,receivedAt,temperatureC,turbidityV,turbidityNtu,ph,phV,feedLevelPct,batteryV,rssi,snr');
    expect(csv.text.trim().split('\n')).toHaveLength(2);
  });

  it('diagnostics are hidden from staff', async () => {
    const asStaff = await request(app).get('/api/devices').set('Cookie', staff).expect(200);
    expect(asStaff.body.devices[0].diagnostics).toBeUndefined();
    const asTech = await request(app).get('/api/devices').set('Cookie', tech).expect(200);
    expect(asTech.body.devices[0].diagnostics).toBeDefined();
  });

  it('user management and key rotation are admin only', async () => {
    await request(app).get('/api/users').set('Cookie', staff).expect(403);
    await request(app).get('/api/users').set('Cookie', tech).expect(403);
    await request(app).post(`/api/devices/${DEVICE}/rotate-key`).set('Cookie', tech).expect(403);
    const list = await request(app).get('/api/users').set('Cookie', admin).expect(200);
    expect(JSON.stringify(list.body)).not.toMatch(/passwordHash|argon2/);
  });

  it('any role can acknowledge alerts', async () => {
    await request(app)
      .post('/api/device/readings')
      .set('X-Device-Key', key)
      .send({ readings: [reading(new Date(), { batteryV: 11 })] });
    const { alerts } = (await request(app).get('/api/alerts?status=open').set('Cookie', tech).expect(200)).body;
    expect(alerts).toHaveLength(1);
    await request(app).patch(`/api/alerts/${alerts[0]._id}/acknowledge`).set('Cookie', tech).expect(200);
    const acked = (await request(app).get('/api/alerts?status=acknowledged').set('Cookie', staff).expect(200)).body;
    expect(acked.alerts).toHaveLength(1);
  });
});

describe('credential separation', () => {
  it('a device key does not work on user routes', async () => {
    await request(app).get('/api/devices').set('X-Device-Key', key).expect(401);
    await request(app).post(`/api/devices/${DEVICE}/feed-commands`).set('X-Device-Key', key).send({ portionG: 500 }).expect(401);
  });

  it('a user session does not work on device routes', async () => {
    await request(app).get('/api/device/commands/next').set('Cookie', admin).expect(401);
    await request(app)
      .post('/api/device/readings')
      .set('Cookie', admin)
      .send({ readings: [reading(new Date())] })
      .expect(401);
  });

  it('rejects a wrong device key', async () => {
    await request(app).get('/api/device/commands/next').set('X-Device-Key', 'not-the-key').expect(401);
  });

  it('a rotated key replaces the old one, and is returned exactly once', async () => {
    const res = await request(app).post(`/api/devices/${DEVICE}/rotate-key`).set('Cookie', admin).expect(200);
    expect(res.body.apiKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.headers['cache-control']).toBe('no-store');
    await request(app).get('/api/device/commands/next').set('X-Device-Key', key).expect(401);
    await request(app).get('/api/device/commands/next').set('X-Device-Key', res.body.apiKey).expect(204);
    const devices = await request(app).get('/api/devices').set('Cookie', admin).expect(200);
    expect(JSON.stringify(devices.body)).not.toContain(res.body.apiKey);
    expect(JSON.stringify(devices.body)).not.toMatch(/apiKeyHash/);
  });
});

describe('auth', () => {
  it('uses a hardened session cookie', async () => {
    const { email, password } = await createUser('staff');
    const res = await request(app).post('/api/auth/login').send({ email, password }).expect(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Max-Age=28800/);
    expect(res.body.user).not.toHaveProperty('passwordHash');
  });

  it('gives the same generic error for unknown email and wrong password', async () => {
    const { email } = await createUser('staff');
    const wrongPassword = await request(app).post('/api/auth/login').send({ email, password: 'nope-nope' }).expect(401);
    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: 'nope-nope' })
      .expect(401);
    expect(wrongPassword.body).toEqual(unknown.body);
  });

  it('a deactivated user is locked out immediately, including existing sessions', async () => {
    const { id, email, password } = await createUser('staff');
    const res = await request(app).post('/api/auth/login').send({ email, password }).expect(200);
    const cookie = sessionCookie(res.headers['set-cookie']);
    await request(app).patch(`/api/users/${id}`).set('Cookie', admin).send({ active: false }).expect(200);
    await request(app).get('/api/auth/me').set('Cookie', cookie).expect(401);
    await request(app).post('/api/auth/login').send({ email, password }).expect(401);
    expect(await User.countDocuments({ _id: id })).toBe(1); // never hard-deleted
  });

  it('rate-limits login attempts to 5 per minute per IP', async () => {
    const limited = createApp();
    for (let i = 0; i < 5; i++) {
      await request(limited).post('/api/auth/login').send({ email: 'x@example.com', password: 'wrong' }).expect(401);
    }
    await request(limited).post('/api/auth/login').send({ email: 'x@example.com', password: 'wrong' }).expect(429);
  });

  it('shows demo credentials only when DEMO_EMAIL and DEMO_PASSWORD are set', async () => {
    expect((await request(app).get('/api/auth/demo').expect(200)).body).toEqual({ demo: null });
    Object.assign(env, { DEMO_EMAIL: 'demo@example.com', DEMO_PASSWORD: 'demo-pass' });
    try {
      const res = await request(app).get('/api/auth/demo').expect(200);
      expect(res.body).toEqual({ demo: { email: 'demo@example.com', password: 'demo-pass' } });
    } finally {
      Object.assign(env, { DEMO_EMAIL: undefined, DEMO_PASSWORD: undefined });
    }
  });

  it('behind Netlify, refuses API requests without a valid proxy signature', async () => {
    const secret = 'proxy-secret-that-is-at-least-32-characters';
    Object.assign(env, { PROXY_SIGNATURE_SECRET: secret });
    try {
      const sign = (key: string) => jwt.sign({ iss: 'netlify' }, key, { algorithm: 'HS256', expiresIn: 60 });
      await request(app).get('/api/health').expect(200); // host health checks hit the API directly
      await request(app).get('/api/auth/demo').expect(403);
      await request(app).get('/api/auth/demo').set('x-nf-sign', sign('wrong-secret-that-is-at-least-32-chars')).expect(403);
      await request(app).post('/api/device/readings').set('X-Device-Key', key).send({ readings: [reading(new Date())] }).expect(403);
      await request(app).get('/api/auth/demo').set('x-nf-sign', sign(secret)).expect(200);
      await request(app)
        .post('/api/device/readings')
        .set('X-Device-Key', key)
        .set('x-nf-sign', sign(secret))
        .send({ readings: [reading(new Date())] })
        .expect(200);
    } finally {
      Object.assign(env, { PROXY_SIGNATURE_SECRET: undefined });
    }
  });

  it('rejects unknown query keys and bad params', async () => {
    await request(app).get('/api/alerts?status=open&$where=1').set('Cookie', staff).expect(400);
    await request(app).get('/api/devices/NOT VALID/readings').set('Cookie', staff).expect(400);
  });

  it('serves health without auth', async () => {
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'up' });
  });
});
