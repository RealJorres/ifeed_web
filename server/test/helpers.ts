import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { inject } from 'vitest';
import { createApp } from '../src/app.ts';
import { connectDb } from '../src/db.ts';
import { hashPassword } from '../src/modules/auth/service.ts';
import { Device } from '../src/modules/devices/model.ts';
import { generateDeviceKey } from '../src/modules/devices/service.ts';
import { User, type Role } from '../src/modules/users/model.ts';

export const app = createApp({ loginLimit: 1000, deviceLimit: 10_000 });

export async function connectTestDb(): Promise<void> {
  await connectDb(`${inject('mongoUri')}ifeed_test_${randomUUID().slice(0, 8)}`);
  // Unique and partial indexes enforce business rules, so they must exist before tests run.
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}

export async function disconnectTestDb(): Promise<void> {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

export async function clearDb(): Promise<void> {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
}

const PASSWORD = 'correct-horse-battery';

export async function createUser(role: Role, overrides: { active?: boolean } = {}) {
  const user = await User.create({
    name: `${role} user`,
    email: `${role}-${randomUUID().slice(0, 6)}@example.com`,
    passwordHash: await hashPassword(PASSWORD),
    role,
    active: overrides.active ?? true,
  });
  return { id: String(user._id), email: user.email, password: PASSWORD };
}

/** Logs in and returns the session cookie ("name=value"). */
export async function loginAs(role: Role): Promise<string> {
  const { email, password } = await createUser(role);
  const res = await request(app).post('/api/auth/login').send({ email, password }).expect(200);
  return sessionCookie(res.headers['set-cookie']);
}

export function sessionCookie(setCookie: unknown): string {
  const first = Array.isArray(setCookie) ? String(setCookie[0]) : String(setCookie);
  return first.split(';')[0] ?? '';
}

export async function createDevice(deviceId = 'ifeed-cage-01', { online = true } = {}) {
  const { key, hash } = generateDeviceKey();
  await Device.create({
    deviceId,
    name: 'Test cage',
    apiKeyHash: hash,
    lastSeenAt: online ? new Date() : null,
  });
  return { deviceId, key };
}

/** Unix seconds, like the firmware sends. */
export function unix(date: Date | number): number {
  return Math.floor((typeof date === 'number' ? date : date.getTime()) / 1000);
}

export function reading(ts: Date, overrides: Record<string, number | null> = {}) {
  return {
    ts: unix(ts),
    temperatureC: 28,
    turbidityV: 3.8,
    turbidityNtu: 20,
    ph: 7.2,
    phV: 2.7,
    feedLevelPct: 70,
    batteryV: 12.8,
    rssi: -98,
    snr: 7.5,
    ...overrides,
  };
}
