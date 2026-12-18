import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.ts';

export const requireProxySignature: RequestHandler = (req, res, next) => {
  const secret = env.PROXY_SIGNATURE_SECRET;
  if (!secret) return next();

  const signature = req.get('x-nf-sign');
  if (signature) {
    try {
      jwt.verify(signature, secret, { algorithms: ['HS256'] });
      return next();
    } catch {
    }
  }
  res.status(403).json({ error: 'Use the site address, not the API host directly.' });
};
