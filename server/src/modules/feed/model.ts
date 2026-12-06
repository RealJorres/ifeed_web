import { randomUUID } from 'node:crypto';
import mongoose, { Schema, type Types } from 'mongoose';

export const COMMAND_STATUSES = ['queued', 'delivered', 'executed', 'failed', 'expired', 'unconfirmed'] as const;
export type CommandStatus = (typeof COMMAND_STATUSES)[number];
/** Statuses during which the command may still dispense feed. */
export const PENDING_STATUSES: CommandStatus[] = ['queued', 'delivered'];

export const FEED_SOURCES = ['schedule', 'manual_web', 'manual_button'] as const;
export type FeedSource = (typeof FEED_SOURCES)[number];
export const MANUAL_SOURCES: FeedSource[] = ['manual_web', 'manual_button'];

const feedCommandSchema = new Schema(
  {
    commandId: { type: String, required: true, unique: true, default: () => randomUUID() },
    deviceId: { type: String, required: true },
    portionG: { type: Number, required: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: COMMAND_STATUSES, required: true, default: 'queued' },
    deliveredAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
    result: {
      dispensedG: { type: Number, default: null },
      error: { type: String, default: null },
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

feedCommandSchema.index({ deviceId: 1, createdAt: -1 });
feedCommandSchema.index({ status: 1, expiresAt: 1 });
// At most one queued/delivered command per device, even under concurrent requests.
feedCommandSchema.index(
  { deviceId: 1 },
  { unique: true, name: 'one_pending_per_device', partialFilterExpression: { status: { $in: PENDING_STATUSES } } },
);

export const FeedCommand = mongoose.model('FeedCommand', feedCommandSchema);

export interface FeedCommandRecord {
  _id: Types.ObjectId;
  commandId: string;
  deviceId: string;
  portionG: number;
  requestedBy: Types.ObjectId;
  status: CommandStatus;
  createdAt: Date;
  deliveredAt: Date | null;
  completedAt: Date | null;
  expiresAt: Date;
  result: { dispensedG: number | null; error: string | null };
}

const feedEventSchema = new Schema(
  {
    deviceId: { type: String, required: true },
    ts: { type: Date, required: true },
    source: { type: String, enum: FEED_SOURCES, required: true },
    portionG: { type: Number, default: null },
    dispensedG: { type: Number, default: null },
    commandId: { type: String, default: null },
  },
  { versionKey: false },
);

feedEventSchema.index({ deviceId: 1, ts: 1, source: 1 }, { unique: true });
feedEventSchema.index({ deviceId: 1, ts: -1 });
// One feed event per web command, whether it came from the ack or from a device event.
feedEventSchema.index(
  { commandId: 1 },
  { unique: true, name: 'one_event_per_command', partialFilterExpression: { commandId: { $type: 'string' } } },
);

export const FeedEvent = mongoose.model('FeedEvent', feedEventSchema);
