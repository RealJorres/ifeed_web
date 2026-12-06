import type { RequestHandler } from 'express';
import { HttpError } from '../lib/http.ts';
import type { Role } from '../modules/users/model.ts';

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw new HttpError(401, 'Please sign in.');
    if (!roles.includes(req.user.role)) throw new HttpError(403, 'Your account is not allowed to do this.');
    next();
  };
}
