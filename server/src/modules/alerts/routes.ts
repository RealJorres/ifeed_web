import { Router } from 'express';
import { currentUser } from '../../middleware/auth.ts';
import { validate } from '../../middleware/validate.ts';
import { alertIdParams, listAlertsQuery, type AlertIdParams, type ListAlertsQuery } from './schemas.ts';
import { acknowledgeAlert, listAlerts } from './service.ts';

export const alertRoutes = Router();

alertRoutes.get('/alerts', validate({ query: listAlertsQuery }), async (req, res) => {
  const { status, deviceId } = req.query as unknown as ListAlertsQuery;
  res.json({ alerts: await listAlerts(status, deviceId) });
});

// Every role may acknowledge.
alertRoutes.patch('/alerts/:id/acknowledge', validate({ params: alertIdParams }), async (req, res) => {
  const { id } = req.params as AlertIdParams;
  res.json({ alert: await acknowledgeAlert(id, currentUser(req).id) });
});
