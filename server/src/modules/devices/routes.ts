import { Router } from 'express';
import { currentUser } from '../../middleware/auth.ts';
import { requireRole } from '../../middleware/requireRole.ts';
import { validate } from '../../middleware/validate.ts';
import { deviceParams, settingsBody, type DeviceParams, type SettingsBody } from './schemas.ts';
import { getDevice, listDevicesWithStatus, rotateDeviceKey, updateSettings } from './service.ts';

export const deviceRoutes = Router();

deviceRoutes.get('/devices', validate({}), async (req, res) => {
  const now = new Date();
  res.json({ devices: await listDevicesWithStatus(currentUser(req).role, now), serverTime: now });
});

deviceRoutes.get('/devices/:deviceId/settings', validate({ params: deviceParams }), async (req, res) => {
  const { deviceId } = req.params as DeviceParams;
  res.json({ settings: (await getDevice(deviceId)).settings });
});

deviceRoutes.put(
  '/devices/:deviceId/settings',
  requireRole('admin'),
  validate({ params: deviceParams, body: settingsBody }),
  async (req, res) => {
    const { deviceId } = req.params as DeviceParams;
    const settings = await updateSettings(deviceId, req.body as SettingsBody);
    req.log.info({ deviceId, settings }, 'device settings updated');
    res.json({ settings });
  },
);

deviceRoutes.post(
  '/devices/:deviceId/rotate-key',
  requireRole('admin'),
  validate({ params: deviceParams }),
  async (req, res) => {
    const { deviceId } = req.params as DeviceParams;
    const apiKey = await rotateDeviceKey(deviceId);
    req.log.warn({ deviceId }, 'device key rotated');
    // The only time the key is ever returned. It is not stored anywhere.
    res.set('Cache-Control', 'no-store').json({ deviceId, apiKey });
  },
);
