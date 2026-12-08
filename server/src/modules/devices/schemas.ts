import { z } from 'zod';

export const deviceIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/, 'Invalid device id');

export const deviceParams = z.strictObject({ deviceId: deviceIdSchema });
export type DeviceParams = z.infer<typeof deviceParams>;

export const settingsBody = z
  .strictObject({
    tempMinC: z.number().min(0).max(45),
    tempMaxC: z.number().min(0).max(45),
    phMin: z.number().min(0).max(14),
    phMax: z.number().min(0).max(14),
    turbidityAlertAboveNtu: z.number().min(0).max(4000).nullable(),
    feedLowPct: z.number().min(0).max(100),
    batteryLowV: z.number().min(0).max(30),
    portionMinG: z.number().int().min(1).max(5000),
    portionMaxG: z.number().int().min(1).max(5000),
    feedCooldownMin: z.number().int().min(0).max(1440),
    commandTtlSec: z.number().int().min(30).max(3600),
    offlineAfterMin: z.number().int().min(1).max(1440),
  })
  .refine((s) => s.tempMinC < s.tempMaxC, { message: 'Minimum temperature must be below maximum', path: ['tempMinC'] })
  .refine((s) => s.phMin < s.phMax, { message: 'Minimum pH must be below maximum', path: ['phMin'] })
  .refine((s) => s.portionMinG <= s.portionMaxG, {
    message: 'Minimum portion must not exceed maximum',
    path: ['portionMinG'],
  });
export type SettingsBody = z.infer<typeof settingsBody>;
