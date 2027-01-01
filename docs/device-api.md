# iFEED Device API

The contract between the **base node** (ESP32 at the farmer's house, LoRa ↔ Wi-Fi bridge) and the iFEED server.
The base node is the only client of these endpoints. Browsers never call them.

- Base URL: `https://<your-host>/api/device`
- Transport: HTTPS only. Bodies are JSON (`Content-Type: application/json`), max 100 KB.
- Auth: header `X-Device-Key: <key>` on every request. The key is 43 characters (32 random bytes, base64url).
  It is printed once by `npm run seed`, or returned once by **Settings → Rotate key**.
  The server stores only its SHA-256 hash. A user's session cookie does **not** work here, and the device key does not work on any other route.
- Rate limit: 120 requests per minute per IP. Over the limit → `429`.
- Every successful call updates the device's "last seen" time. If the base node has been quiet for
  `offlineAfterMin` (default 5 min), it shows as offline and manual feeding is disabled.

## Conventions

| Thing | Rule |
|---|---|
| Timestamps sent by the device (`ts`) | **Unix seconds, UTC**, from the DS3231 RTC. Integer. |
| Timestamps returned to the device (`expiresAt`) | Unix seconds, UTC. |
| Future timestamps | Items with `ts` more than **5 minutes** ahead of server time are rejected one by one (counted in `rejected`), never the whole batch. Fix the RTC. |
| Past timestamps | Always accepted. Late uploads are expected. Readings older than 365 days are deleted automatically. |
| Duplicates | Safe to resend. A reading is identified by `ts`. A feed event is identified by (`ts`, `source`), or by `commandId` if present. Resends are counted in `duplicates`. |
| Missing sensor values | Send `null` or leave the field out. |
| Faulty sensor values | Values outside the physical range (e.g. DS18B20 `-127`) are stored as `null` and do **not** fail the batch. |
| Unknown fields | Rejected with `400`. Fix the firmware. |

**Retry rule:** on a network error, `5xx` or `429`, keep the batch buffered and retry later (back off 10 s → 60 s).
On `400`, the batch is malformed and resending won't help: log it, drop it, and move on. On `401`, the key is wrong (possibly rotated).

### Error format

```json
{ "error": "Invalid request", "details": [{ "path": "readings.0.ts", "message": "Invalid input: expected number, received string" }] }
```

| Status | Meaning |
|---|---|
| 400 | Malformed JSON, failed validation, unknown fields |
| 401 | Missing or wrong `X-Device-Key` |
| 404 | Unknown route, or command not found for this device |
| 409 | Ack for a command that was never delivered |
| 413 | Body over 100 KB |
| 429 | Rate limited |
| 5xx | Server problem: retry later |

---

## 1. Upload readings

`POST /api/device/readings`

Send 1–200 readings per request, oldest first. After an outage, upload the backlog in batches of 200.

| Field | Type | Range kept (outside → null) |
|---|---|---|
| `ts` | integer, Unix s | required |
| `temperatureC` | number \| null | −55 … 125 |
| `turbidityV` | number \| null | 0 … 5 (sensor volts; lower = murkier) |
| `turbidityNtu` | number \| null | 0 … 4000 (the field node's NTU estimate; higher = murkier) |
| `ph` | number \| null | 0 … 14 |
| `phV` | number \| null | 0 … 5 (pH board Po volts; shown under Diagnostics for calibration) |
| `feedLevelPct` | number \| null | 0 … 100 (optional sensor) |
| `batteryV` | number \| null | 0 … 30 (optional sensor) |
| `rssi` | number \| null | −200 … 0 (dBm, LoRa packet from the cage) |
| `snr` | number \| null | −50 … 50 (dB) |

Request:

```http
POST /api/device/readings HTTP/1.1
Host: ifeed.example.com
X-Device-Key: <43-character key>
Content-Type: application/json

{
  "readings": [
    { "ts": 1793476800, "temperatureC": 28.31, "turbidityV": 4.171, "turbidityNtu": 26, "phV": 2.462, "ph": 7.21, "rssi": -101, "snr": 6.5 },
    { "ts": 1793476810, "temperatureC": 28.29, "turbidityV": 4.168, "turbidityNtu": 30, "phV": 2.465, "ph": 7.20, "rssi": -99,  "snr": 7.0 }
  ]
}
```

Response `200`:

```json
{ "accepted": 2, "duplicates": 0, "rejected": 0 }
```

Sending the same batch again:

```json
{ "accepted": 0, "duplicates": 2, "rejected": 0 }
```

Once `accepted + duplicates + rejected` equals the batch size, delete the batch from the buffer.

Leave out sensors the device doesn't have. The dashboard shows feed level and battery only after a device has sent a value for them.

### From the field node's LoRa packet

The field node sends `IFD,<seq>,<YYYY-MM-DD HH:MM:SS>,<temp_c>,<turb_v>,<turb_ntu>,<ph_v>,<ph>`, with an empty field
when a sensor has no valid reading. The base node turns each packet into one reading:

| Packet field | JSON field | Note |
|---|---|---|
| `seq` | (not sent) | Only for counting lost packets on the base node |
| timestamp | `ts` | **Convert to Unix seconds UTC.** The field node's RTC keeps Philippine time (UTC+8), so subtract 8 h: `DateTime(y, mo, d, h, mi, s).unixtime() - 8 * 3600` with RTClib |
| `temp_c` | `temperatureC` | |
| `turb_v` | `turbidityV` | |
| `turb_ntu` | `turbidityNtu` | |
| `ph_v` | `phV` | |
| `ph` | `ph` | |
| (LoRa) | `rssi`, `snr` | `LoRa.packetRssi()` and `LoRa.packetSnr()` on the base node |
| empty field | `null` | |

Skipping the 8 h conversion stores every reading 8 hours in the future, so the server rejects them all (`rejected`).
Two packets with the same RTC second count as one reading (the second is a `duplicate`).

The server checks alert thresholds (temperature, turbidity, feed level, battery) against the **newest reading it holds**,
so an old reading in a late batch never opens an alert.

## 2. Upload events

`POST /api/device/events`

Send 1–200 events per request.

| Field | Type | Notes |
|---|---|---|
| `ts` | integer, Unix s | required |
| `type` | `"feed"` \| `"feed_jam"` \| `"boot"` | required |
| `source` | `"schedule"` \| `"manual_button"` \| `"manual_web"` | for `feed`; defaults to `schedule` (or `manual_web` if `commandId` is set) |
| `portionG` | number \| null | grams requested |
| `dispensedG` | number \| null | grams fed (measured or estimated) |
| `commandId` | UUID \| null | only for feeds triggered by a web command |
| `firmwareVersion` | string \| null | for `boot`; shown under Diagnostics (≤ 40 chars) |

- `feed` records a feeding. Send one for each **scheduled** feed and each **cage-button** feed.
  You don't need to send one for a web command: the ack records it. If you do, include its `commandId` and it is de-duplicated.
- `feed_jam` opens a **critical** "Feeder jammed" alert. The next successful feed (`dispensedG > 0`) resolves it.
- `boot` updates the firmware version shown in Diagnostics.

Request:

```http
POST /api/device/events HTTP/1.1
X-Device-Key: …
Content-Type: application/json

{
  "events": [
    { "ts": 1793470000, "type": "boot", "firmwareVersion": "1.2.0" },
    { "ts": 1793476800, "type": "feed", "source": "schedule", "portionG": 200, "dispensedG": 197 },
    { "ts": 1793477400, "type": "feed_jam", "portionG": 200, "dispensedG": 35 }
  ]
}
```

Response `200`:

```json
{ "accepted": 3, "duplicates": 0, "rejected": 0 }
```

## 3. Get the next feed command

`GET /api/device/commands/next`

Poll regularly while online (the base node firmware uses 10 s, the simulator 3 s). This call atomically takes the oldest
non-expired queued command and marks it **delivered**, so each command is handed out once.

Response `204 No Content`: nothing to do.

Response `200`:

```json
{ "commandId": "0b9f6a52-3c1e-4f43-9d0a-4f5f1d6e2a10", "portionG": 150, "expiresAt": 1793477520 }
```

`portionG` is whole grams: 500, 1000, 2000 or 3000.

**Firmware rules (safety):**

1. Relay the command to the field node over LoRa with `commandId`, `portionG` and `expiresAt`.
2. The field node must **not** dispense if its RTC time is past `expiresAt`. In that case, ack `failed` with `dispensedG: 0`.
3. The field node must remember the last ~10 `commandId`s it executed and never run the same one twice, because LoRa retries can duplicate packets.

If no ack arrives by `expiresAt + 60 s`, the server marks the command **unconfirmed** and tells the user to check the cage before feeding again.
A queued command that is never picked up by `expiresAt` becomes **expired** ("Nothing was fed").

## Heartbeat

`GET /api/device/ping` → `204 No Content`

Records "last seen" and nothing else. Call it about once a minute when there's nothing to upload, so the website keeps
showing the base node online (and reports a quiet field node as *stale data*, not *offline*). Unlike
`/commands/next`, it never takes a feed command.

## 4. Acknowledge a command

`POST /api/device/commands/:commandId/ack`

| Field | Type | Notes |
|---|---|---|
| `status` | `"executed"` \| `"failed"` | required |
| `dispensedG` | number \| null | grams fed, measured or estimated (send even on failure if any feed came out) |
| `error` | string \| null | short reason for `failed`, ≤ 200 chars, shown to the user verbatim |

Success:

```http
POST /api/device/commands/0b9f6a52-3c1e-4f43-9d0a-4f5f1d6e2a10/ack HTTP/1.1
X-Device-Key: …
Content-Type: application/json

{ "status": "executed", "dispensedG": 148 }
```

Response `200`:

```json
{ "commandId": "0b9f6a52-3c1e-4f43-9d0a-4f5f1d6e2a10", "status": "executed" }
```

Failure:

```json
{ "status": "failed", "dispensedG": 35, "error": "Feeder jammed" }
```

Response `200`:

```json
{ "commandId": "0b9f6a52-3c1e-4f43-9d0a-4f5f1d6e2a10", "status": "failed" }
```

- **Idempotent.** Re-sending an ack returns `200` with the status already recorded and changes nothing, even if the body differs.
  Buffer acks like any other upload and retry until you get `200`.
- **Late acks win.** An ack for a command the server already marked `unconfirmed` still records the real result.
- `404`: the command doesn't exist or belongs to another device. Drop the ack.
- `409`: the command was never delivered (`queued` or `expired`). Drop the ack.

## Reference firmware

`firmware/base_node/` in this project is a complete base node sketch built on this contract: it keeps the SD log as the
upload buffer, converts the field node's Philippine-time timestamps to UTC, uploads in batches of 100, retries with
back-off, and sends a heartbeat. Wi-Fi and the device key are entered with AT commands in Serial Monitor.
It fetches feed commands every 10 s while it hears the field node, and relays them over LoRa to `firmware/field_node/`.

That field node has no load cell on the hopper: its `dispensedG` is **estimated** from gate-open time and a measured flow rate.
It sends `dispensedG: 0` for a skipped scheduled feed, `null` when power was lost mid-feed, and never sends `feed_jam`.

### LoRa messages between the nodes

| Message | Direction | Meaning |
|---|---|---|
| `IFD,<seq>,<time>,<temp_c>,<turb_v>,<turb_ntu>,<ph_v>,<ph>` | field → base | Readings |
| `IFC,<commandId>,<grams>,<expiresAt>` | base → field | Feed command, repeated every 1.7 s until `IFK` or expiry |
| `IFK,<commandId>` | field → base | Command received |
| `IFR,<id>,<S\|B\|W>,<time>,<grams>,<dispensed>,<commandId>,<result>` | field → base | Feeding record (schedule, button, website), repeated until `IFA` |
| `IFA,<id>` | base → field | The website has the record |

`<time>` is Philippine time, `<expiresAt>` is Unix seconds UTC. `<dispensed>` is empty when unknown.
`<result>`: 0 completed, 1 flow rate not measured, 2 open too long, 3 already feeding, 4 being calibrated, 5 too late,
6 clock wrong, 7 amount not allowed, 8 stopped at the cage, 9 could not save the command.

## Example base-node loop

```text
every 10 s:  buffer a reading from the field node
every 3 s:   if Wi-Fi up:
               flush buffered events, then acks, then readings (≤200 per request, oldest first)
               GET /commands/next → if 200, relay to field node; on reply, buffer the ack
```
