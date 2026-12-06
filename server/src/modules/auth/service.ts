import * as argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { CookieOptions } from 'express';
import { env } from '../../config/env.ts';
import { User, type UserRecord } from '../users/model.ts';

export const SESSION_COOKIE = 'ifeed_session';
const SESSION_TTL_SEC = 8 * 60 * 60;
const OBJECT_ID = /^[a-f0-9]{24}$/;

export const sessionCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/',
  maxAge: SESSION_TTL_SEC * 1000,
};

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

// Used when the email is unknown so both paths take about the same time.
const dummyHash = hashPassword('timing-equaliser-not-a-real-password');

/** Returns the user on success, or null. Never says which part was wrong. */
export async function verifyLogin(email: string, password: string): Promise<UserRecord | null> {
  const user = await User.findOne({ email: email.toLowerCase() })
    .select('+passwordHash')
    .lean<UserRecord & { passwordHash: string }>();
  if (!user) {
    await argon2.verify(await dummyHash, password).catch(() => false);
    return null;
  }
  const ok = await argon2.verify(user.passwordHash, password).catch(() => false);
  if (!ok || !user.active) return null;
  const { passwordHash: _omit, ...rest } = user;
  return rest;
}

export function signSessionToken(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, { algorithm: 'HS256', subject: userId, expiresIn: SESSION_TTL_SEC });
}

/** Returns the user id from a valid token, or null. */
export function verifySessionToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
    const sub = typeof payload === 'object' ? payload.sub : undefined;
    return typeof sub === 'string' && OBJECT_ID.test(sub) ? sub : null;
  } catch {
    return null;
  }
}
