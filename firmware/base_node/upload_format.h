// iFEED base node: turns one SD-log row into one reading for the website's device API.
// Plain C/C++ (no Arduino calls), so it can also be compiled and tested on a PC.
//
// SD log row (written by logPacket):
//   timestamp,seq,temperature_c,turbidity_v,turbidity_ntu,ph_v,ph,rssi_dbm,snr_db
//   2026-12-06 01:20:00,42,28.31,4.171,26,2.462,7.21,-101,6.5
// JSON reading (POST /api/device/readings, see docs/device-api.md):
//   {"ts":1796491200,"temperatureC":28.31,"turbidityV":4.171,"turbidityNtu":26,"phV":2.462,"ph":7.21,"rssi":-101,"snr":6.5}
#pragma once

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// The field node's DS3231 keeps Philippine time (it is set from a PC clock in Manila).
// The website stores UTC, so subtract 8 hours. The Philippines has no daylight saving time.
static const int32_t FIELD_RTC_UTC_OFFSET_SEC = 8 * 3600;

// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's days_from_civil).
static inline int32_t daysFromCivil(int y, int m, int d) {
  y -= m <= 2;
  const int era = (y >= 0 ? y : y - 399) / 400;
  const int yoe = y - era * 400;                                  // [0, 399]
  const int doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1; // [0, 365]
  const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;           // [0, 146096]
  return era * 146097 + doe - 719468;
}

// "2026-12-06 01:20:00" in Philippine time -> Unix seconds (UTC). False if the text isn't a sane date.
static inline bool manilaTimestampToUnix(const char* text, uint32_t* unixOut) {
  int y, mo, d, h, mi, s;
  if (sscanf(text, "%4d-%2d-%2d %2d:%2d:%2d", &y, &mo, &d, &h, &mi, &s) != 6) return false;
  if (y < 2024 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return false;
  if (h < 0 || mi < 0 || s < 0) return false;
  const int64_t local = (int64_t)daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60 + s;
  *unixOut = (uint32_t)(local - FIELD_RTC_UTC_OFFSET_SEC);
  return true;
}

// Splits "a,b,,d" in place, keeping empty fields. Returns the number of fields.
static inline int splitFields(char* s, char* fields[], int maxFields) {
  int n = 0;
  fields[n++] = s;
  for (; *s && n < maxFields; s++) {
    if (*s == ',') {
      *s = '\0';
      fields[n++] = s + 1;
    }
  }
  return n;
}

// Writes a JSON number, or null when the CSV cell is empty or not a finite number.
static inline void jsonNumber(char* out, size_t outLen, const char* cell, int decimals) {
  while (*cell == ' ') cell++;
  if (*cell == '\0') {
    snprintf(out, outLen, "null");
    return;
  }
  char* end;
  const double v = strtod(cell, &end);
  while (*end == ' ' || *end == '\r' || *end == '\n') end++;
  if (end == cell || *end != '\0' || !isfinite(v)) {
    snprintf(out, outLen, "null");
    return;
  }
  snprintf(out, outLen, "%.*f", decimals, v);
}

// One SD-log row -> one JSON reading. False for the header row, a short/corrupt row, or a bad timestamp.
// `row` is modified (split in place). `out` needs ~200 bytes.
static inline bool csvRowToJson(char* row, char* out, size_t outLen) {
  size_t len = strlen(row);
  while (len > 0 && (row[len - 1] == '\r' || row[len - 1] == '\n')) row[--len] = '\0';

  char* f[10];
  if (splitFields(row, f, 10) != 9) return false;  // also rejects the "timestamp,seq,..." header via the date check

  uint32_t ts;
  if (!manilaTimestampToUnix(f[0], &ts)) return false;

  char temp[24], turbV[24], turbNtu[24], phV[24], ph[24], rssi[24], snr[24];
  jsonNumber(temp, sizeof(temp), f[2], 2);
  jsonNumber(turbV, sizeof(turbV), f[3], 3);
  jsonNumber(turbNtu, sizeof(turbNtu), f[4], 0);
  jsonNumber(phV, sizeof(phV), f[5], 3);
  jsonNumber(ph, sizeof(ph), f[6], 2);
  jsonNumber(rssi, sizeof(rssi), f[7], 0);
  jsonNumber(snr, sizeof(snr), f[8], 1);

  const int n = snprintf(out, outLen,
                         "{\"ts\":%lu,\"temperatureC\":%s,\"turbidityV\":%s,\"turbidityNtu\":%s,"
                         "\"phV\":%s,\"ph\":%s,\"rssi\":%s,\"snr\":%s}",
                         (unsigned long)ts, temp, turbV, turbNtu, phV, ph, rssi, snr);
  return n > 0 && (size_t)n < outLen;
}
