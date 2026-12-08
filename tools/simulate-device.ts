/**
 * Impersonates the base node so the app can be tested before the hardware is ready.
 * Sends what the real iFEED field node measures: water temperature, turbidity (volts + NTU) and pH
 * (+ probe voltage), with the LoRa RSSI/SNR the base node sees. No feed-level or battery sensor.
 *
 *   npm run simulate              realistic: offline gaps, jams, lost acks
 *   npm run simulate -- --steady  always online, every command succeeds
 *
 * Reads SIM_BASE_URL and SIM_DEVICE_KEY from ../.env.
 */
const BASE_URL = (process.env.SIM_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const KEY = process.env.SIM_DEVICE_KEY;
const STEADY = process.argv.includes('--steady');

if (!KEY || KEY.startsWith('paste-')) {
  console.error('Set SIM_DEVICE_KEY in .env to the key printed by `npm run seed` (or rotated in Settings).');
  process.exit(1);
}

const READING_EVERY_MS = 10_000;
const POLL_EVERY_MS = 3_000;
const SCHEDULED_FEED_EVERY_MS = 30 * 60_000;
const BATCH_SIZE = 200;

interface Reading {
  ts: number;
  temperatureC: number;
  turbidityV: number;
  turbidityNtu: number;
  ph: number;
  phV: number;
  rssi: number;
  snr: number;
}
interface DeviceEvent {
  ts: number;
  type: 'feed' | 'feed_jam' | 'boot';
  source?: 'schedule' | 'manual_button';
  portionG?: number;
  dispensedG?: number;
  firmwareVersion?: string;
}
interface Command {
  commandId: string;
  portionG: number;
  expiresAt: number;
}

const state = {
  readings: [] as Reading[],
  events: [{ ts: unixNow(), type: 'boot', firmwareVersion: 'sim-1.0.0' }] as DeviceEvent[],
  pendingAcks: [] as { commandId: string; body: object }[],
  offlineUntil: 0,
  heatUntil: 0,
  lastScheduledFeed: Date.now(),
};

function unixNow(): number {
  return Math.floor(Date.now() / 1000);
}
const rand = (min: number, max: number) => min + Math.random() * (max - min);
const round = (n: number, digits: number) => Number(n.toFixed(digits));
const log = (...args: unknown[]) => console.log(new Date().toLocaleTimeString(), ...args);
const isOffline = () => Date.now() < state.offlineUntil;

async function api(method: string, path: string, body?: object): Promise<Response> {
  return fetch(`${BASE_URL}/api/device${path}`, {
    method,
    headers: { 'X-Device-Key': KEY!, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
}

function makeReading(): Reading {
  const hour = (Date.now() / 3_600_000 + 8) % 24; // Manila hour of day
  const daily = Math.sin(((hour - 9) / 24) * 2 * Math.PI); // warmest mid-afternoon
  if (!STEADY && Date.now() > state.heatUntil && Math.random() < 0.004) {
    state.heatUntil = Date.now() + 3 * 60_000;
    log('🌡  heat excursion for 3 min');
  }
  const heat = Date.now() < state.heatUntil ? 4.5 : 0;
  // Same formulas as the field node firmware (DFRobot NTU curve; pH line through two buffer points).
  const turbidityV = round(4.17 + rand(-0.02, 0.02), 3);
  const ph = 7.2 + 0.25 * daily + rand(-0.03, 0.03); // photosynthesis lifts pH in the afternoon
  const phV = 2.525 + ((ph - 6.86) * (3.04 - 2.525)) / (4.0 - 6.86);
  return {
    ts: unixNow(),
    temperatureC: round(28 + 1.8 * daily + heat + rand(-0.15, 0.15), 2),
    turbidityV,
    turbidityNtu: turbidityV >= 4.2 ? 0 : Math.round(-1120.4 * turbidityV ** 2 + 5742.3 * turbidityV - 4352.9),
    ph: round(ph, 2),
    phV: round(phV, 3),
    rssi: Math.round(rand(-108, -92)),
    snr: round(rand(2, 9), 1),
  };
}

function dispense(portionG: number): number {
  return Math.round(portionG * rand(0.96, 1.02));
}

/** Uploads everything buffered while offline, oldest first, in batches. */
async function flush(): Promise<void> {
  while (state.events.length) {
    const batch = state.events.slice(0, BATCH_SIZE);
    const res = await api('POST', '/events', { events: batch });
    if (!res.ok) throw new Error(`events upload failed: ${res.status} ${await res.text()}`);
    state.events.splice(0, batch.length);
  }
  while (state.pendingAcks.length) {
    const ack = state.pendingAcks[0]!;
    const res = await api('POST', `/commands/${ack.commandId}/ack`, ack.body);
    if (!res.ok && res.status !== 404 && res.status !== 409) throw new Error(`ack failed: ${res.status}`);
    log(`↩  ack ${ack.commandId.slice(0, 8)} → ${res.status} ${await res.text()}`);
    state.pendingAcks.shift();
  }
  while (state.readings.length) {
    const batch = state.readings.slice(0, BATCH_SIZE);
    const res = await api('POST', '/readings', { readings: batch });
    if (!res.ok) throw new Error(`readings upload failed: ${res.status} ${await res.text()}`);
    const result = await res.json();
    if (batch.length > 1) log(`⬆  backfilled ${batch.length} readings`, result);
    state.readings.splice(0, batch.length);
  }
}

async function tick(): Promise<void> {
  state.readings.push(makeReading());

  if (Date.now() - state.lastScheduledFeed >= SCHEDULED_FEED_EVERY_MS) {
    state.lastScheduledFeed = Date.now();
    const dispensedG = dispense(200);
    state.events.push({ ts: unixNow(), type: 'feed', source: 'schedule', portionG: 200, dispensedG });
    log(`🐟 scheduled feed: ${dispensedG} g`);
  }

  if (!STEADY && !isOffline() && Math.random() < 0.01) {
    const gapSec = Math.round(rand(90, 420));
    state.offlineUntil = Date.now() + gapSec * 1000;
    log(`📴 going offline for ${gapSec}s (buffering)`);
  }
  if (isOffline()) return;

  try {
    await flush();
  } catch (err) {
    log('⚠  upload error, will retry:', (err as Error).message);
  }
}

async function execute(command: Command): Promise<void> {
  const delaySec = rand(3, 15);
  log(`📥 command ${command.commandId.slice(0, 8)}: ${command.portionG} g (field node replies in ${delaySec.toFixed(0)}s)`);
  await new Promise((r) => setTimeout(r, delaySec * 1000));

  const roll = STEADY ? 1 : Math.random();
  if (roll < 0.1) {
    log(`🙈 ack for ${command.commandId.slice(0, 8)} lost over LoRa (never sent)`);
    return;
  }
  let body: object;
  if (unixNow() > command.expiresAt) {
    // Firmware rule: never dispense after expiresAt.
    body = { status: 'failed', dispensedG: 0, error: 'Command arrived after it expired; nothing was dispensed.' };
  } else if (roll < 0.2) {
    const dispensedG = dispense(command.portionG * rand(0, 0.3));
    body = { status: 'failed', dispensedG, error: 'Feeder jammed' };
    state.events.push({ ts: unixNow(), type: 'feed_jam', portionG: command.portionG, dispensedG });
    log(`🛑 jam while dispensing ${command.commandId.slice(0, 8)}`);
  } else {
    body = { status: 'executed', dispensedG: dispense(command.portionG) };
  }
  state.pendingAcks.push({ commandId: command.commandId, body });
  if (!isOffline()) await flush().catch((err) => log('⚠  ack upload error, will retry:', (err as Error).message));
}

let busy = false;
async function poll(): Promise<void> {
  if (busy || isOffline()) return;
  busy = true;
  try {
    const res = await api('GET', '/commands/next');
    if (res.status === 200) await execute((await res.json()) as Command);
    else if (res.status !== 204) log(`⚠  poll returned ${res.status}: ${await res.text()}`);
  } catch (err) {
    log('⚠  poll error:', (err as Error).message);
  } finally {
    busy = false;
  }
}

log(`Simulating base node against ${BASE_URL}${STEADY ? ' (steady mode)' : ''}. Ctrl-C to stop.`);
await tick();
setInterval(tick, READING_EVERY_MS);
setInterval(poll, POLL_EVERY_MS);
