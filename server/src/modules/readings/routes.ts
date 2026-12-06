import { Router } from 'express';
import { currentDevice } from '../../middleware/deviceAuth.ts';
import { requireRole } from '../../middleware/requireRole.ts';
import { validate } from '../../middleware/validate.ts';
import { deviceParams, type DeviceParams } from '../devices/schemas.ts';
import { getDevice } from '../devices/service.ts';
import { rangeQuery, readingsBody, type RangeQuery, type ReadingsBody } from './schemas.ts';
import { downsampleReadings, ingestReadings, streamReadingsCsv } from './service.ts';

/** Mounted under /api/device (base node, X-Device-Key). */
export const readingDeviceRoutes = Router();

readingDeviceRoutes.post('/readings', validate({ body: readingsBody }), async (req, res) => {
  const { readings } = req.body as ReadingsBody;
  const result = await ingestReadings(currentDevice(req), readings);
  req.log.info({ deviceId: currentDevice(req).deviceId, ...result }, 'readings ingested');
  res.json(result);
});

/** Mounted under /api (users, session cookie). */
export const readingUserRoutes = Router();

readingUserRoutes.get(
  '/devices/:deviceId/readings',
  validate({ params: deviceParams, query: rangeQuery }),
  async (req, res) => {
    const { deviceId } = req.params as DeviceParams;
    const { from, to } = req.query as unknown as RangeQuery;
    await getDevice(deviceId);
    res.json({ deviceId, from, to, ...(await downsampleReadings(deviceId, from, to)) });
  },
);

readingUserRoutes.get(
  '/devices/:deviceId/readings.csv',
  requireRole('admin', 'technician'),
  validate({ params: deviceParams, query: rangeQuery }),
  async (req, res) => {
    const { deviceId } = req.params as DeviceParams;
    const { from, to } = req.query as unknown as RangeQuery;
    await getDevice(deviceId);
    await streamReadingsCsv(res, deviceId, from, to);
  },
);
