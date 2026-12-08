import mongoose, { Schema } from 'mongoose';

export const ALERT_TYPES = [
  'temp_high',
  'temp_low',
  'ph_low',
  'ph_high',
  'turbidity',
  'feed_low',
  'battery_low',
  'feed_jam',
  'device_offline',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export const ALERT_STATUSES = ['open', 'acknowledged', 'resolved'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];
export const ACTIVE_ALERT_STATUSES: AlertStatus[] = ['open', 'acknowledged'];

export type AlertSeverity = 'warning' | 'critical';

const alertSchema = new Schema({
  deviceId: { type: String, required: true },
  type: { type: String, enum: ALERT_TYPES, required: true },
  severity: { type: String, enum: ['warning', 'critical'], required: true },
  value: { type: Number, default: null },
  message: { type: String, required: true },
  status: { type: String, enum: ALERT_STATUSES, required: true, default: 'open' },
  openedAt: { type: Date, required: true, default: Date.now },
  acknowledgedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  acknowledgedAt: { type: Date, default: null },
  resolvedAt: { type: Date, default: null },
});

// At most one open or acknowledged alert per (device, type).
alertSchema.index(
  { deviceId: 1, type: 1 },
  { unique: true, name: 'one_active_per_type', partialFilterExpression: { status: { $in: ACTIVE_ALERT_STATUSES } } },
);
alertSchema.index({ status: 1, openedAt: -1 });

export const Alert = mongoose.model('Alert', alertSchema);
