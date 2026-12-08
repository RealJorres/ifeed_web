import { isDuplicateKeyError, trusted } from '../../db.ts';
import { HttpError } from '../../lib/http.ts';
import type { DeviceSettings } from '../devices/model.ts';
import type { ReadingRecord } from '../readings/model.ts';
import { ACTIVE_ALERT_STATUSES, Alert, type AlertSeverity, type AlertStatus, type AlertType } from './model.ts';

/** Opens an alert unless one of this type is already open or acknowledged for the device. */
export async function openAlert(
  deviceId: string,
  type: AlertType,
  severity: AlertSeverity,
  value: number | null,
  message: string,
  now = new Date(),
): Promise<void> {
  try {
    await Alert.updateOne(
      { deviceId, type, status: trusted({ $in: ACTIVE_ALERT_STATUSES }) },
      { $setOnInsert: { severity, value, message, status: 'open', openedAt: now } },
      { upsert: true },
    );
  } catch (err) {
    // A concurrent request opened the same alert first; the unique index kept it to one.
    if (!isDuplicateKeyError(err)) throw err;
  }
}

export async function resolveAlert(deviceId: string, type: AlertType, now = new Date()): Promise<void> {
  await Alert.updateMany(
    { deviceId, type, status: trusted({ $in: ACTIVE_ALERT_STATUSES }) },
    { $set: { status: 'resolved', resolvedAt: now } },
  );
}

interface Check {
  type: AlertType;
  severity: AlertSeverity;
  value: number | null;
  /** breached: open; cleared: resolve; hold: leave as is (value missing, or inside the margin band). */
  state: CheckState;
  message: string;
}

type CheckState = 'breached' | 'cleared' | 'hold';

/**
 * How far a value must move back past its limit before an open alert resolves, so a
 * reading hovering at the limit (e.g. battery at 12.0 V overnight) doesn't flap open/resolved.
 */
export const RESOLVE_MARGIN = { tempC: 0.5, ph: 0.2, turbidityNtu: 10, feedPct: 5, batteryV: 0.2 } as const;

function aboveLimit(v: number | null, limit: number, margin: number): CheckState {
  if (v === null) return 'hold';
  return v > limit ? 'breached' : v <= limit - margin ? 'cleared' : 'hold';
}

function belowLimit(v: number | null, limit: number, margin: number): CheckState {
  if (v === null) return 'hold';
  return v < limit ? 'breached' : v >= limit + margin ? 'cleared' : 'hold';
}

/** Threshold checks for one reading. Shared rules: README "Alert rules". */
export function readingChecks(r: ReadingRecord, s: DeviceSettings): Check[] {
  const t = r.temperatureC;
  const ph = r.ph;
  const turb = r.turbidityNtu;
  const feed = r.feedLevelPct;
  const batt = r.batteryV;
  return [
    {
      type: 'temp_high',
      severity: 'critical',
      value: t,
      state: aboveLimit(t, s.tempMaxC, RESOLVE_MARGIN.tempC),
      message: `Water temperature ${t?.toFixed(1)} °C is above the ${s.tempMaxC} °C limit.`,
    },
    {
      type: 'temp_low',
      severity: 'critical',
      value: t,
      state: belowLimit(t, s.tempMinC, RESOLVE_MARGIN.tempC),
      message: `Water temperature ${t?.toFixed(1)} °C is below the ${s.tempMinC} °C limit.`,
    },
    {
      type: 'ph_low',
      severity: 'warning',
      value: ph,
      state: belowLimit(ph, s.phMin, RESOLVE_MARGIN.ph),
      message: `Water pH ${ph?.toFixed(2)} is below the ${s.phMin} limit (too acidic).`,
    },
    {
      type: 'ph_high',
      severity: 'warning',
      value: ph,
      state: aboveLimit(ph, s.phMax, RESOLVE_MARGIN.ph),
      message: `Water pH ${ph?.toFixed(2)} is above the ${s.phMax} limit (too alkaline).`,
    },
    {
      type: 'turbidity',
      severity: 'warning',
      value: turb,
      // Off (and any open alert resolved) while no limit is set.
      state:
        s.turbidityAlertAboveNtu === null
          ? 'cleared'
          : aboveLimit(turb, s.turbidityAlertAboveNtu, RESOLVE_MARGIN.turbidityNtu),
      message: `Water looks murky: turbidity ${turb?.toFixed(0)} NTU (alert above ${s.turbidityAlertAboveNtu} NTU).`,
    },
    {
      type: 'feed_low',
      severity: 'warning',
      value: feed,
      state: belowLimit(feed, s.feedLowPct, RESOLVE_MARGIN.feedPct),
      message: `Feed hopper is at ${feed?.toFixed(0)}%. Refill soon (alert below ${s.feedLowPct}%).`,
    },
    {
      type: 'battery_low',
      severity: 'warning',
      value: batt,
      state: belowLimit(batt, s.batteryLowV, RESOLVE_MARGIN.batteryV),
      message: `Battery is low at ${batt?.toFixed(2)} V (alert below ${s.batteryLowV} V).`,
    },
  ];
}

export async function evaluateReading(deviceId: string, reading: ReadingRecord, settings: DeviceSettings) {
  for (const check of readingChecks(reading, settings)) {
    if (check.state === 'breached') {
      await openAlert(deviceId, check.type, check.severity, check.value, check.message);
    } else if (check.state === 'cleared') {
      await resolveAlert(deviceId, check.type);
    }
  }
}

export async function listAlerts(status: AlertStatus, deviceId?: string) {
  const filter = deviceId ? { status, deviceId } : { status };
  const sortField = status === 'resolved' ? 'resolvedAt' : 'openedAt';
  return Alert.find(filter).sort({ [sortField]: -1 }).limit(200).lean();
}

export async function acknowledgeAlert(id: string, userId: string) {
  const alert = await Alert.findOneAndUpdate(
    { _id: id, status: 'open' },
    { $set: { status: 'acknowledged', acknowledgedBy: userId, acknowledgedAt: new Date() } },
    { returnDocument: 'after' },
  ).lean();
  if (alert) return alert;

  const existing = await Alert.findById(id).lean();
  if (!existing) throw new HttpError(404, 'Alert not found.');
  if (existing.status === 'resolved') throw new HttpError(409, 'This alert is already resolved.');
  return existing; // Already acknowledged: nothing to change.
}
