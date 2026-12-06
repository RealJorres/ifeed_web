import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.ts';

/**
 * When the API sits behind a Netlify proxy (README "Deploy: Netlify + Render"), Netlify signs every
 * proxied request with PROXY_SIGNATURE_SECRET in the `x-nf-sign` header (HS256 JWS). Requests without
 * a valid signature reached the API host directly, bypassing Netlify, so their X-Forwarded-For can't be
 * trusted for rate limiting: refuse them. Off when PROXY_SIGNATURE_SECRET is unset.
 */
export const requireProxySignature: RequestHandler = (req, res, next) => {
  const secret = env.PROXY_SIGNATURE_SECRET;
  if (!secret) return next();

  const signature = req.get('x-nf-sign');
  if (signature) {
    try {
      jwt.verify(signature, secret, { algorithms: ['HS256'] });
      return next();
    } catch {
      // Fall through to 403.
    }
  }
  res.status(403).json({ error: 'Use the site address, not the API host directly.' });
};
