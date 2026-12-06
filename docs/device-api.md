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
| `turbidityV` | number \| null | 0 … 5 (raw volts; lower = murkier) |
| `feedLevelPct` | number \| null | 0 … 100 |
| `batteryV` | number \| null | 0 … 30 |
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
    { "ts": 1793476800, "temperatureC": 28.31, "turbidityV": 3.72, "feedLevelPct": 64.5, "batteryV": 12.61, "rssi": -101, "snr": 6.5 },
    { "ts": 1793476810, "temperatureC": 28.29, "turbidityV": 3.70, "feedLevelPct": 64.5, "batteryV": 12.60, "rssi": -99,  "snr": 7.0 }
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
| `dispensedG` | number \| null | grams measured by the load cell |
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

Poll every few seconds (the simulator uses 3 s) while online. This call atomically takes the oldest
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

## 4. Acknowledge a command

`POST /api/device/commands/:commandId/ack`

| Field | Type | Notes |
|---|---|---|
| `status` | `"executed"` \| `"failed"` | required |
| `dispensedG` | number \| null | grams measured by the load cell (send even on failure if any feed came out) |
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

## Example base-node loop

```text
every 10 s:  buffer a reading from the field node
every 3 s:   if Wi-Fi up:
               flush buffered events, then acks, then readings (≤200 per request, oldest first)
               GET /commands/next → if 200, relay to field node; on reply, buffer the ack
```
