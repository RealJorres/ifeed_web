import { Router } from 'express';
import { currentUser } from '../../middleware/auth.ts';
import { currentDevice } from '../../middleware/deviceAuth.ts';
import { requireRole } from '../../middleware/requireRole.ts';
import { validate } from '../../middleware/validate.ts';
import { deviceParams, type DeviceParams } from '../devices/schemas.ts';
import { getDevice } from '../devices/service.ts';
import {
  ackBody,
  commandParams,
  createCommandBody,
  eventsBody,
  feedEventsQuery,
  type AckBody,
  type CommandParams,
  type CreateCommandBody,
  type EventsBody,
  type FeedEventsQuery,
} from './schemas.ts';
import {
  ackCommand,
  createFeedCommand,
  getCommand,
  ingestEvents,
  listFeedEvents,
  takeNextCommand,
} from './service.ts';

/** Mounted under /api/device (base node, X-Device-Key). */
export const feedDeviceRoutes = Router();

feedDeviceRoutes.post('/events', validate({ body: eventsBody }), async (req, res) => {
  const device = currentDevice(req);
  const result = await ingestEvents(device, (req.body as EventsBody).events);
  req.log.info({ deviceId: device.deviceId, ...result }, 'device events ingested');
  res.json(result);
});

feedDeviceRoutes.get('/commands/next', validate({}), async (req, res) => {
  const device = currentDevice(req);
  const command = await takeNextCommand(device.deviceId);
  if (!command) {
    res.status(204).end();
    return;
  }
  req.log.info({ deviceId: device.deviceId, commandId: command.commandId }, 'feed command delivered');
  res.json({
    commandId: command.commandId,
    portionG: command.portionG,
    // Unix seconds, like every device timestamp. The field node must not dispense after this.
    expiresAt: Math.floor(command.expiresAt.getTime() / 1000),
  });
});

feedDeviceRoutes.post(
  '/commands/:commandId/ack',
  validate({ params: commandParams, body: ackBody }),
  async (req, res) => {
    const device = currentDevice(req);
    const { commandId } = req.params as CommandParams;
    const result = await ackCommand(device.deviceId, commandId, req.body as AckBody);
    req.log.info({ deviceId: device.deviceId, ...result }, 'feed command acked');
    res.json(result);
  },
);

/** Mounted under /api (users, session cookie). */
export const feedUserRoutes = Router();

feedUserRoutes.post(
  '/devices/:deviceId/feed-commands',
  requireRole('admin', 'staff'),
  validate({ params: deviceParams, body: createCommandBody }),
  async (req, res) => {
    const { deviceId } = req.params as DeviceParams;
    const user = currentUser(req);
    const device = await getDevice(deviceId);
    const command = await createFeedCommand(device, (req.body as CreateCommandBody).portionG, user.id);
    req.log.info({ deviceId, commandId: command.commandId, portionG: command.portionG, userId: user.id }, 'feed requested');
    res.status(201).json({ command });
  },
);

feedUserRoutes.get('/feed-commands/:commandId', validate({ params: commandParams }), async (req, res) => {
  const { commandId } = req.params as CommandParams;
  res.json({ command: await getCommand(commandId) });
});

feedUserRoutes.get(
  '/devices/:deviceId/feed-events',
  validate({ params: deviceParams, query: feedEventsQuery }),
  async (req, res) => {
    const { deviceId } = req.params as DeviceParams;
    const { from, to, limit } = req.query as unknown as FeedEventsQuery;
    await getDevice(deviceId);
    res.json({ events: await listFeedEvents(deviceId, from, to, limit) });
  },
);
