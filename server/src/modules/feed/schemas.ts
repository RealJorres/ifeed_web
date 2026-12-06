import { z } from 'zod';
import { deviceTs } from '../readings/schemas.ts';
import { FEED_SOURCES } from './model.ts';

const grams = z.number().min(0).max(10_000);

// ---- Device API ----

export const eventItem = z.strictObject({
  ts: deviceTs,
  type: z.enum(['feed', 'feed_jam', 'boot']),
  source: z.enum(FEED_SOURCES).nullable().optional(),
  portionG: grams.nullable().optional(),
  dispensedG: grams.nullable().optional(),
  commandId: z.uuid().nullable().optional(),
  // Optional on "boot" so the dashboard can show the running firmware.
  firmwareVersion: z.string().trim().min(1).max(40).nullable().optional(),
});
export type EventItem = z.infer<typeof eventItem>;

export const eventsBody = z.strictObject({
  events: z.array(eventItem).min(1).max(200),
});
export type EventsBody = z.infer<typeof eventsBody>;

export const commandParams = z.strictObject({ commandId: z.uuid('Invalid command id') });
export type CommandParams = z.infer<typeof commandParams>;

export const ackBody = z.strictObject({
  status: z.enum(['executed', 'failed']),
  dispensedG: grams.nullable().optional(),
  error: z.string().trim().max(200).nullable().optional(),
});
export type AckBody = z.infer<typeof ackBody>;

// ---- User API ----

export const createCommandBody = z.strictObject({
  portionG: z.number().int('Portion must be a whole number of grams').positive(),
});
export type CreateCommandBody = z.infer<typeof createCommandBody>;

const isoDate = z.iso.datetime({ offset: true }).transform((s) => new Date(s));

export const feedEventsQuery = z.strictObject({
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type FeedEventsQuery = z.infer<typeof feedEventsQuery>;
