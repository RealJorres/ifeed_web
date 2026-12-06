import { z } from 'zod';
import { deviceIdSchema } from '../devices/schemas.ts';
import { ALERT_STATUSES } from './model.ts';

export const listAlertsQuery = z.strictObject({
  status: z.enum(ALERT_STATUSES).default('open'),
  deviceId: deviceIdSchema.optional(),
});
export type ListAlertsQuery = z.infer<typeof listAlertsQuery>;

export const alertIdParams = z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/, 'Invalid alert id') });
export type AlertIdParams = z.infer<typeof alertIdParams>;
