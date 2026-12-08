import mongoose, { Schema } from 'mongoose';

const RETENTION_DAYS = 365;

const readingSchema = new Schema(
  {
    deviceId: { type: String, required: true },
    // Device (RTC, UTC) time of the measurement. Uploads can arrive much later.
    ts: { type: Date, required: true },
    receivedAt: { type: Date, required: true, default: Date.now },
    temperatureC: { type: Number, default: null },
    // Turbidity sensor output (volts) and the field node's NTU estimate from it (higher NTU = murkier).
    turbidityV: { type: Number, default: null },
    turbidityNtu: { type: Number, default: null },
    // pH, and the pH board's Po voltage (kept for calibration checks).
    ph: { type: Number, default: null },
    phV: { type: Number, default: null },
    feedLevelPct: { type: Number, default: null },
    batteryV: { type: Number, default: null },
    rssi: { type: Number, default: null },
    snr: { type: Number, default: null },
  },
  { versionKey: false },
);

readingSchema.index({ deviceId: 1, ts: 1 }, { unique: true });
readingSchema.index({ ts: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 3600 });

export const Reading = mongoose.model('Reading', readingSchema);

export interface ReadingRecord {
  deviceId: string;
  ts: Date;
  receivedAt: Date;
  temperatureC: number | null;
  turbidityV: number | null;
  turbidityNtu: number | null;
  ph: number | null;
  phV: number | null;
  feedLevelPct: number | null;
  batteryV: number | null;
  rssi: number | null;
  snr: number | null;
}
