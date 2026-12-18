import type { Request, RequestHandler } from 'express';
import { HttpError } from '../lib/http.ts';
import type { AuthUser } from '../types/express.d.ts';
import { SESSION_COOKIE, verifySessionToken } from '../modules/auth/service.ts';
import { User, type UserRecord } from '../modules/users/model.ts';

export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  const userId = typeof token === 'string' ? verifySessionToken(token) : null;
  if (!userId) throw new HttpError(401, 'Please sign in.');

  const user = await User.findById(userId).lean<UserRecord>();
  if (!user || !user.active) throw new HttpError(401, 'Please sign in.');

  req.user = { id: String(user._id), name: user.name, email: user.email, role: user.role };
  next();
};

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  return req.user;
}
