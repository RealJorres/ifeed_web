import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.ts';
import { logger } from './config/logger.ts';
import { isDbConnected } from './db.ts';
import { requireAuth } from './middleware/auth.ts';
import { deviceAuth } from './middleware/deviceAuth.ts';
import { apiNotFound, errorHandler } from './middleware/errorHandler.ts';
import { requireProxySignature } from './middleware/proxySignature.ts';
import { validate } from './middleware/validate.ts';
import { alertRoutes } from './modules/alerts/routes.ts';
import { authRoutes } from './modules/auth/routes.ts';
import { deviceRoutes } from './modules/devices/routes.ts';
import { feedDeviceRoutes, feedUserRoutes } from './modules/feed/routes.ts';
import { readingDeviceRoutes, readingUserRoutes } from './modules/readings/routes.ts';
import { userRoutes } from './modules/users/routes.ts';

const CLIENT_DIST = fileURLToPath(new URL('../../client/dist/', import.meta.url));

export interface AppOptions {
  /** Login attempts per minute per IP. */
  loginLimit?: number;
  /** Device API requests per minute per IP. */
  deviceLimit?: number;
}

export function createApp({ loginLimit = 5, deviceLimit = 120 }: AppOptions = {}) {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          // The Vite build only emits same-origin scripts and stylesheets.
          'script-src': ["'self'"],
          'style-src': ["'self'"],
          'img-src': ["'self'", 'data:'],
          'connect-src': ["'self'"],
          // TLS is terminated by the host; upgrading would break plain-http local runs.
          'upgrade-insecure-requests': null,
        },
      },
    }),
  );
  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      customLogLevel: (req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        // The base node polls every few seconds; empty polls and heartbeats are noise.
        const quiet = req.url === '/api/device/commands/next' || req.url === '/api/device/ping';
        return res.statusCode === 204 && quiet ? 'debug' : 'info';
      },
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', validate({}), (_req, res) => {
    const db = isDbConnected();
    res.status(db ? 200 : 503).json({ status: db ? 'ok' : 'degraded', db: db ? 'up' : 'down', time: new Date() });
  });

  // Everything below health must come through the Netlify proxy when PROXY_SIGNATURE_SECRET is set.
  app.use('/api', requireProxySignature);

  // Base node API: X-Device-Key only.
  const deviceApi = Router();
  // Heartbeat: deviceAuth already recorded "last seen". Keeps the base node "online" while it has nothing to upload.
  deviceApi.get('/ping', validate({}), (_req, res) => {
    res.status(204).end();
  });
  deviceApi.use(readingDeviceRoutes, feedDeviceRoutes);
  app.use(
    '/api/device',
    rateLimit({
      windowMs: 60_000,
      limit: deviceLimit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests' },
    }),
    deviceAuth,
    deviceApi,
    apiNotFound,
  );

  // Browser API: session cookie only.
  const loginLimiter = rateLimit({
    windowMs: 60_000,
    limit: loginLimit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many sign-in attempts. Please wait a minute and try again.' },
  });
  app.use('/api/auth', authRoutes(loginLimiter));
  app.use('/api', requireAuth, deviceRoutes, readingUserRoutes, feedUserRoutes, alertRoutes, userRoutes);
  app.use('/api', apiNotFound);

  // Production: serve the built client from the same origin.
  if (existsSync(join(CLIENT_DIST, 'index.html'))) {
    app.use(
      express.static(CLIENT_DIST, {
        index: false,
        setHeaders: (res, path) => {
          if (path.includes(`${sep}assets${sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(join(CLIENT_DIST, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
