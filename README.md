# iFEED Web

Monitoring and manual feeding for the iFEED IoT fish feeder at a fish cage in Marinduque.

- **Field node** (ESP32 at the cage): sensors and feeder motor, LoRa 433 MHz only.
- **Base node** (ESP32 at the farmer's house): bridges LoRa ↔ Wi-Fi. It is the only client of the device API.
- **This app**: one Express service that serves the JSON API under `/api` and the React client from the same origin.

```
browser ──HTTPS(cookie)──▶ Express ──▶ MongoDB Atlas
base node ──HTTPS(X-Device-Key)──▶ /api/device/*
```

Device API contract for the firmware: [docs/device-api.md](docs/device-api.md).

## Repository layout

| Path | What |
|---|---|
| `server/` | Express 5 + Mongoose 9 API, sweeper job, Vitest tests |
| `client/` | Vite + React 19 + React Router (declarative) + TanStack Query + Tailwind v4 |
| `tools/` | `seed.ts` (first admin + device) and `simulate-device.ts` (fake base node) |
| `docs/` | Device API contract |
| `firmware/` | ESP32 sketches for the base node (receiver) and the field node (cage) |

## Local setup

Requirements: Node.js 26 LTS (see `.nvmrc`) and a MongoDB connection string (Atlas free tier works, see below).

```bash
npm install
```

```bash
cp .env.example .env
```

Edit `.env`: set `MONGODB_URI`, a random `JWT_SECRET` (≥ 32 chars), and the `SEED_ADMIN_*` values. Then:

```bash
npm run seed
```

`npm run seed` prints the device API key **once**. Put it in `SIM_DEVICE_KEY` in `.env` (and later in the base node firmware).

Start the API server and the client together (output is prefixed `[server]` / `[client]`; Ctrl-C stops both):

```bash
npm run dev
```

Then, in a second terminal, start the fake base node if you have no hardware:

```bash
npm run simulate
```

Open the URL Vite prints (http://localhost:5173 unless that port is taken) and sign in with the seeded admin.
The Vite dev server proxies `/api` to the API on port 3000. `npm run dev:server` and `npm run dev:client` still run each one alone.

`npm run simulate -- --steady` disables random outages, jams, and lost acks.

To fill charts for a demo, `npm run synthetic -- --from 2026-12-07 --to 2026-12-08` writes one reading a minute
(temperature, pH, turbidity, with a rain shower and a short LoRa dropout) plus three scheduled feedings a day, for those
Philippine days up to now. It writes straight to `MONGODB_URI`, so check which database that is first. Every record is
tagged `synthetic`, and `npm run synthetic -- --delete` removes exactly those, never real device data.

### Demo login on the sign-in page

For a demo, set `DEMO_EMAIL` and `DEMO_PASSWORD` in `.env` (usually the seeded admin) and restart the server.
The login page then shows them with a **Fill in demo login** button. Anyone who opens the site can read them,
so leave both empty for a real deployment (the default). Setting only one of them stops the server at startup.

### Tests

```bash
npm test
```

Vitest with Supertest and mongodb-memory-server. The first run downloads a MongoDB binary (~800 MB).
The tests cover ingest (duplicates, future timestamps, alert open/auto-resolve), the full command lifecycle
(delivered, executed, expired, unconfirmed, late ack, idempotent ack, cooldown, one-pending rule, concurrency), and RBAC
(roles, and device keys vs. user sessions being non-interchangeable).

## MongoDB Atlas setup

1. Create a free **M0** cluster. Pick the region nearest to your host (e.g. Singapore `ap-southeast-1`).
2. **Database Access** → add user `ifeed_app` with a generated password, role *Read and write to any database*
   (or scope it to the `ifeed` database).
3. **Network Access** → add your host's outbound IPs. `0.0.0.0/0` works for hosts with changing IPs, but then rely on a strong password.
4. **Connect → Drivers** → copy the `mongodb+srv://…` string, insert the password, and add the database name:
   `mongodb+srv://ifeed_app:<password>@<cluster>.mongodb.net/ifeed?retryWrites=true&w=majority`
5. Indexes (unique keys, the 365-day TTL on readings, the one-active-alert and one-pending-command rules) are created automatically when the server starts.

All timestamps are stored in UTC. The UI shows them in Asia/Manila.

## Production build and deployment

```bash
npm run build && npm start
```

`build` type-checks and bundles the client into `client/dist`, then compiles the server to `server/dist`.
`start` runs `server/dist/index.js`, which serves `/api` and the built client on `PORT` (one origin, no CORS).
`.env` is loaded if present; on a host, set real environment variables instead.

Any Node host works (Render, Railway, Fly.io, a VPS). Example for **Render** (Web Service):

| Setting | Value |
|---|---|
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check path | `/api/health` |
| Env vars | `NODE_ENV=production`, `MONGODB_URI`, `JWT_SECRET`, `TRUST_PROXY=1` |

Notes:

- **Run exactly one instance.** The sweeper job and rate limiters run in-process (see decisions below).
- `TRUST_PROXY` is the number of reverse proxies in front of the app. Rate limits are per client IP, so this must be right: usually `1` on PaaS, `0` when exposed directly.
- The session cookie is `Secure`, so production must be served over HTTPS (all PaaS hosts do this). `http://localhost` works for local testing because browsers treat it as secure.
- Enable gzip/brotli at the host or CDN if it is available. It noticeably helps slow rural connections.
- Leave `DEMO_EMAIL` / `DEMO_PASSWORD` unset in production. When set, the login page shows them to everyone.
- Run `npm run seed` once against the production database (from your machine with the production `MONGODB_URI`).

## Deploy: Netlify + Render

Netlify only hosts static files and short-lived functions. It can't keep the Express server running, and the server
needs that for the 60-second sweeper and the base node polling every 3 s. So the split is:

- **Netlify** serves the React client and forwards `/api/*` to the API ([netlify.toml](netlify.toml)).
  Browsers and the base node only use the Netlify address, so there's still one origin and the session cookie works unchanged.
- **Render** (free Web Service) runs the API and the sweeper.

Both deploy from a Git repository (GitHub, GitLab, or Bitbucket), so push this project to one first.

First, generate one shared secret for the proxy signature:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

**1. Render** (New → Web Service → your repository):

| Setting | Value |
|---|---|
| Name | `ifeed-api` (gives `https://ifeed-api.onrender.com`) |
| Build command | `npm ci --include=dev && npm run build -w server` |
| Start command | `npm start` |
| Health check path | `/api/health` |
| Env vars | `NODE_ENV=production`, `MONGODB_URI`, `JWT_SECRET`, `TRUST_PROXY=2`, `PROXY_SIGNATURE_SECRET=<the secret>`, `MONGOMS_DISABLE_POSTINSTALL=1` |

`TRUST_PROXY=2` because each request passes two proxies: Netlify, then Render's load balancer.
In Atlas **Network Access**, allow Render's outbound IPs (or `0.0.0.0/0` with a strong password).

**2. Netlify** (Add new project → Import from Git → your repository):

- Build settings come from `netlify.toml`. Node 26 comes from `.nvmrc`.
- If Render gave your service a different URL, change the `to =` host in `netlify.toml` first.
- **Site configuration → Environment variables:** add `API_SIGNATURE_TOKEN` = the same secret. Then redeploy.
  That's the only variable Netlify needs. Don't copy the Render ones (`MONGODB_URI`, `JWT_SECRET`, `NODE_ENV`, …) here:
  Netlify only builds and serves the client, and `NODE_ENV=production` would skip the build tools (`netlify.toml` guards against that).

**3. Finish:**

- Run `npm run seed` once from your machine with the Atlas `MONGODB_URI`.
- Point the base node at `https://<your-site>.netlify.app/api/device`, **not** the Render address.
  With `PROXY_SIGNATURE_SECRET` set, the API answers `403` to anything that skipped Netlify (except `/api/health`).
  That's what keeps the per-IP rate limits honest: `X-Forwarded-For` is only trusted when the request came through Netlify.
- Render's free tier sleeps after about 15 minutes without traffic. The base node's polling keeps it awake.
  Without a device, the first page load after a quiet spell can take up to a minute, or fail once while the API wakes up.

## Base node firmware

[`firmware/base_node/`](firmware/base_node/) is the receiver sketch with Wi-Fi upload added. LoRa reception, the SD log
and the LCD work as before; a second task on core 0 uploads the SD log to the website.

1. Arduino IDE: board **ESP32 Dev Module**; libraries **LoRa** (Sandeep Mistry) and **LiquidCrystal I2C**.
   Wi-Fi, HTTPS and SD come with the ESP32 board package. Open `base_node.ino` and upload.
2. Open Serial Monitor at 115200 baud and enter the settings once. They are saved in the ESP32's flash:

   ```
   AT+WIFI="name","password"
   AT+KEY=<device key from npm run seed, or Settings → Rotate key>
   AT+STATUS
   ```

   For an open network, use `AT+WIFI="name"`.
3. **Set the field node's clock to Philippine time** (`T2026-12-06 01:20:00` in its Serial Monitor). The base node
   subtracts 8 hours to get UTC. A wrong RTC shows up as `rejected` readings on the base node's Serial Monitor.

How it behaves:

- **Nothing is lost offline.** `/upload_pos.txt` on the SD card records how much of `/base_log.csv` is uploaded.
  After an outage it catches up in batches of 100. Without an SD card, up to 20 minutes of readings wait in RAM.
- **First run starts from new rows**, so bench-test rows already on the card don't reach the website.
  Set `UPLOAD_EXISTING_ROWS_ON_FIRST_RUN = true` to upload them too.
- **LCD row 4** shows `R:<RSSI> SD:OK WEB:OK`. `WEB:--` = no Wi-Fi, `WEB:KEY` = wrong or rotated device key,
  `WEB:SET` = Wi-Fi or device key not entered yet, `WEB:ERR` = server or connection problem (it retries, backing off from 10 s to 60 s).
- **No secrets in the source.** The Wi-Fi password and device key are typed in, never compiled in, so the sketch is one file
  that is safe to share. Serial Monitor never prints them back. They are stored unencrypted in flash, so rotate the key if the
  board is lost. The website address is `API_HOST` at the top of the sketch.
- **Unset field clock:** rows dated before 2024 can't be placed in time, so they stay on the SD card and are not uploaded.
  Serial Monitor says how many were skipped.
- **Heartbeat:** with nothing to upload it calls `/api/device/ping` every minute, so the site shows it online.
- **Diagnostics** on the website shows firmware `base-1.2.0` after the first boot message.
- **HTTPS is verified** against DigiCert Global Root G2, the root of the `*.netlify.app` certificate (valid until 2038).
  If uploads ever fail with a TLS/connection error while the site works in a browser, Netlify has changed
  certificate authority: replace `ROOT_CA` with the new root (browser padlock → certificate → top of the chain → export PEM).
- **Feed Now:** see [Feed Now, end to end](#feed-now-end-to-end). It needs base node `base-1.2.0` or later and field node `field-1.0.0` or later.
- **Requests:** it asks for feed commands every 10 s and uploads readings every 30 s. Netlify counts every request
  (2 credits per 10,000, 300 credits a month on the Free plan, and sites pause when they run out). This uses about
  70 credits a month; asking every 3 s would use about 170 for commands alone.

## Field node firmware

[`firmware/field_node/`](firmware/field_node/) reads the sensors, sends them over LoRa, and runs the feeder.

Libraries: **LoRa** (Sandeep Mistry), **OneWire**, **DallasTemperature**, **LiquidCrystal I2C**, **RTClib** (Adafruit),
**ESP32Servo** and **HX711** (Bogdan Necula). Board **ESP32 Dev Module**, Serial Monitor at 115200 baud with **Newline**.

| Part | Pins |
|---|---|
| Servo gate (MG996R) | signal D27; its own 5 V 2 A supply, grounds joined |
| Spinner driver (BTS7960) | RPWM D16, LPWM D17, 10k from each to GND |
| HX711 scale (calibration only) | DT D39 (VN), SCK D13, powered from 3V3 |
| LoRa | NSS D5, RST D14, DIO0 D2, SCK D18, MISO D19, MOSI D23 |
| Temperature, turbidity, pH | D4, D34, D35 (10k/20k dividers on D34 and D35) |
| Buttons UP, DOWN, SELECT, FEED | D32, D33, D25, D26 |

Calibration constants are at the top of the sketch: `TURB_CLEAR_V` is the turbidity sensor's voltage in clean water, and
`PH_CAL1_*` / `PH_CAL2_*` are the two pH buffers with the Po voltage measured in each. `sendInterval` is 10 s for testing;
use 60 s or more in the field and raise `LINK_TIMEOUT` in the base node to about 3.5 times that.

Before it will feed, measure the flow rate: `tare` with the empty container, `cal 1000` with a known 1000 g, then `rate 10`,
put the filled container on the scale, and `done`. Type `help` for every command.

**Amounts are estimates.** The gate is opened for a time worked out from the measured flow rate. Nothing weighs the feed
during a feeding, so an empty hopper or a blocked pipe still reports the full amount, and no jam alert is raised.

Safety limits: gate open at most 90 s per feed, spinner capped at 50 %, no feeding until the flow rate is measured, outputs
off first at boot, FEED button or `stop` stops at once. If the program hangs for 5 s, the ESP32 restarts and closes the gate.
Website and schedule feeds are refused while the gate is open by hand, the spinner is being tested, or a calibration is
unfinished. Disconnect the spinner's power before putting hands near it: a website command can start it.

## Feed Now, end to end

1. The base node takes the command from the website, but only while it is hearing the field node. Otherwise the command
   stays queued and expires with "Nothing was fed".
2. It sends the command over LoRa every 1.7 s until the field node answers or the command expires.
3. The field node saves the command id in flash **before** moving anything and never runs an id twice (last 10 kept).
   It refuses a command that is past its expiry or more than an hour ahead, which means its clock is wrong.
4. The result is saved in flash and sent again until the website has it. The base node confirms a record to the field node
   only after the website accepted it, so nothing is lost if the base node restarts or the internet is down.
   Up to 12 records wait; after that the oldest is dropped.
5. If the power goes out during a website feed, no result is sent, because the amount is unknown. The website shows "no
   confirmation" and asks you to check the cage. Scheduled and button feeds cut short are logged with no amount.

Scheduled and button feeds are logged on the website the same way. A skipped scheduled feed is logged as 0 g.
LoRa messages are not signed, so someone nearby with a matching radio could send a feed command; the limits above still apply.

## Roles

| | admin | staff | technician |
|---|:-:|:-:|:-:|
| View dashboard, history, alerts | ✓ | ✓ | ✓ |
| Acknowledge alerts | ✓ | ✓ | ✓ |
| Feed now | ✓ | ✓ | |
| Diagnostics (RSSI, SNR, firmware, last seen) | ✓ | | ✓ |
| CSV export | ✓ | | ✓ |
| Settings, users, device key rotation | ✓ | | |

Enforced on the server. The UI also hides controls a role can't use.

## Alert rules

Evaluated on the newest stored reading after each upload. At most one open or acknowledged alert per (device, type).
Alerts resolve automatically once the value is back past the limit **by a margin** (hysteresis). A value hovering at a limit
(battery at 12.0 V overnight, water at 32 °C) therefore stays one alert instead of flapping between open and resolved.

| Type | Opens when | Resolves when | Severity |
|---|---|---|---|
| `temp_high` / `temp_low` | outside `tempMinC`–`tempMaxC` (24–32 °C) | 0.5 °C back inside | critical |
| `ph_low` / `ph_high` | outside `phMin`–`phMax` (6.5–8.5) | 0.2 back inside | warning |
| `turbidity` | above `turbidityAlertAboveNtu` NTU (off while `null`) | 10 NTU below it, or turned off | warning |
| `feed_low` | below `feedLowPct` (20 %) | 5 % above it | warning |
| `battery_low` | below `batteryLowV` (12.0 V) | 0.2 V above it | warning |
| `feed_jam` | `feed_jam` event | next successful feed | critical |
| `device_offline` | no contact for `offlineAfterMin` (5 min) | next contact | critical |

The margins are `RESOLVE_MARGIN` in `server/src/modules/alerts/service.ts`.
Dashboard cards judge the current value against the limits only, so a card can read OK while its alert is still open inside the margin.
Temperature cards also show **warning** within 1 °C of a limit.

## Decisions and simplifications

Choices made where the spec was open:

- **Sensors match the iFEED field node:** water temperature, pH (with the probe's Po voltage) and turbidity
  (volts and the node's NTU estimate). The pH range defaults to 6.5–8.5, a common range for warm-water fish farming;
  set your own in Settings. Turbidity alerts are off until you set an NTU limit, since NTU depends on `TURB_CLEAR_V`
  being calibrated in the field node.
- **Feed level and battery stay hidden until a device reports them.** The current field node has neither sensor.
  `Device.sensors` records each sensor a device has ever sent a value for; the cards, charts and alerts appear once it does.
- **Manual portions are presets only:** 500 g, 1 kg, 2 kg and 3 kg (`PORTION_PRESETS_G` in `server/src/modules/feed/service.ts`). The original spec had a number input
  and a 500 g maximum; there is now no number input, the server rejects any other amount, and `portionMaxG` defaults to 3000 g.
  `portionMinG` and `portionMaxG` only narrow the list: a preset outside them is hidden and refused.
- **Device timestamps are Unix seconds** (integers), both ways. They're the easiest for ESP32 firmware.
- **Future readings are rejected per item**, not per batch, and counted in an extra `rejected` field in the response.
  Rejecting a whole batch for one bad RTC value would leave the base node retrying it forever.
- **Out-of-range sensor values become `null`** instead of failing validation (e.g. DS18B20 `-127`), for the same reason.
- **Firmware version** comes from an optional `firmwareVersion` field on the `boot` event. The spec defines the field but not how it's reported.
- **Web-command feedings are recorded from the ack**, as a `manual_web` FeedEvent. A device `feed` event carrying the same `commandId` is de-duplicated.
- **Cooldown** counts from the latest manual feeding (web or cage button), and also from any `unconfirmed` command, since it might have fed.
  A failed command that dispensed nothing doesn't start the cooldown.
- **Portion-limit violations return 409** like the other blocked-feed reasons (the spec lists them together), with a `code`
  (`portion`, `offline`, `pending`, `cooldown`) for the UI.
- **Stale vs. offline:** *offline* means the base node hasn't called in for `offlineAfterMin`. *Stale* means it's calling in,
  but the newest reading is older than that (e.g. the LoRa link to the cage is down).
- **Diagnostics are server-filtered:** RSSI, SNR, firmware, and last-seen are left out of `/api/devices` for staff.
- **Devices that have never connected** don't get an offline alert. They aren't installed yet.
- **One-pending-command and one-active-alert** rules are enforced by partial unique indexes, so they also hold under concurrent requests.
- **Feed-event listing** without `from` returns the most recent events (used for "last 5 feedings").
- **Sparklines are plain SVG.** Recharts is loaded only on the History page, to keep the dashboard light.
- **No compression middleware.** It would add a dependency; enable compression at the host instead.
- **Rate limits and the sweeper are in-process.** That's correct for a single instance. Scaling out would need a shared rate-limit store and a single job runner.
- **Users are never deleted**, only deactivated. Deactivation and role changes take effect on the user's next request.
  Admins can't deactivate or demote themselves.

## Extension points (out of scope for v1)

- **Feeding schedules:** add a `schedule` field to `Device.settings` and a device endpoint to fetch it; FeedEvents already record `source: "schedule"`.
- **Notifications (SMS/push):** call a notifier from `openAlert()` in `server/src/modules/alerts/service.ts`. It's the single place alerts are created.
- **Live updates:** clients poll today (15 s, 2 s while a feed is active). WebSockets/SSE could replace the polling hooks in `client/src/api/hooks.ts`.
- **More devices:** the schema, API, and UI (device picker in the header) already handle several.
