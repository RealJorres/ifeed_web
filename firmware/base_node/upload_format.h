#pragma once

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const int32_t FIELD_RTC_UTC_OFFSET_SEC = 8 * 3600;

static inline int32_t daysFromCivil(int y, int m, int d) {
  y -= m <= 2;
  const int era = (y >= 0 ? y : y - 399) / 400;
  const int yoe = y - era * 400;
  const int doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
  const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + doe - 719468;
}

static inline bool manilaTimestampToUnix(const char* text, uint32_t* unixOut) {
  int y, mo, d, h, mi, s;
  if (sscanf(text, "%4d-%2d-%2d %2d:%2d:%2d", &y, &mo, &d, &h, &mi, &s) != 6) return false;
  if (y < 2024 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return false;
  if (h < 0 || mi < 0 || s < 0) return false;
  const int64_t local = (int64_t)daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60 + s;
  *unixOut = (uint32_t)(local - FIELD_RTC_UTC_OFFSET_SEC);
  return true;
}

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

static inline bool csvRowToJson(char* row, char* out, size_t outLen) {
  size_t len = strlen(row);
  while (len > 0 && (row[len - 1] == '\r' || row[len - 1] == '\n')) row[--len] = '\0';

  char* f[10];
  if (splitFields(row, f, 10) != 9) return false;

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
