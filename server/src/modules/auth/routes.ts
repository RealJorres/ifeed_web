import { Router, type RequestHandler } from 'express';
import { env } from '../../config/env.ts';
import { HttpError } from '../../lib/http.ts';
import { validate } from '../../middleware/validate.ts';
import { currentUser, requireAuth } from '../../middleware/auth.ts';
import { toPublicUser } from '../users/model.ts';
import { loginBody, type LoginBody } from './schemas.ts';
import { SESSION_COOKIE, sessionCookieOptions, signSessionToken, verifyLogin } from './service.ts';

export function authRoutes(loginLimiter: RequestHandler): Router {
  const router = Router();

  router.post('/login', loginLimiter, validate({ body: loginBody }), async (req, res) => {
    const { email, password } = req.body as LoginBody;
    const user = await verifyLogin(email, password);
    if (!user) throw new HttpError(401, 'Incorrect email or password.');

    res.cookie(SESSION_COOKIE, signSessionToken(String(user._id)), sessionCookieOptions);
    req.log.info({ userId: String(user._id) }, 'user logged in');
    res.json({ user: toPublicUser(user) });
  });

  router.post('/logout', validate({}), (_req, res) => {
    const { maxAge: _omit, ...clearOptions } = sessionCookieOptions;
    res.clearCookie(SESSION_COOKIE, clearOptions);
    res.status(204).end();
  });

  // Public on purpose: demo deployments show a sign-in on the login page. Off unless DEMO_* are set.
  router.get('/demo', validate({}), (_req, res) => {
    const { DEMO_EMAIL: email, DEMO_PASSWORD: password } = env;
    res.json({ demo: email && password ? { email, password } : null });
  });

  router.get('/me', requireAuth, validate({}), (req, res) => {
    const user = currentUser(req);
    res.json({ user });
  });

  return router;
}
