// iFEED Base Node (Receiver + uploader)
// Receives sensor packets from the field node over LoRa, shows them on Serial Monitor and the LCD
// (if connected), saves every reading to the SD card, and uploads the SD log to the iFEED website
// over Wi-Fi whenever internet is available.
//
// Setup:
//   1. Copy secrets.example.h to secrets.h in this folder and fill in Wi-Fi, device key, site address.
//   2. Board: ESP32 Dev Module. Libraries: LoRa (Sandeep Mistry), LiquidCrystal I2C. WiFi, HTTPClient,
//      WiFiClientSecure and SD come with the ESP32 board package.
//
// How uploading works (docs/device-api.md in the project has the full contract):
//   - The SD log (/base_log.csv) is the upload buffer. /upload_pos.txt remembers how far it has been
//     uploaded, so a power cut or a week without internet loses nothing and never uploads a row twice.
//   - If the SD card is missing, the newest readings wait in RAM instead (about 20 minutes' worth).
//   - Uploads run in their own task on core 0, so a slow connection never blocks LoRa reception.
//   - With nothing to upload, the node sends a heartbeat every minute so the website shows it online.
//   - It does NOT fetch feed commands yet (the field node can't receive them), so "Feed now" on the
//     website expires with "Nothing was fed". That is the safe outcome.

#include <SPI.h>
#include <LoRa.h>
#include <SD.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>

#include "secrets.h"        // WIFI_SSID, WIFI_PASSWORD, DEVICE_KEY, API_HOST (copy secrets.example.h)
#include "upload_format.h"  // SD-log row -> JSON reading, Philippine time -> UTC

#define FIRMWARE_VERSION "base-1.0.0"

// LoRa (same wiring as the field node, on the default SPI bus)
#define LORA_SS        5
#define LORA_RST       14
#define LORA_DIO0      2
#define LORA_FREQ      433E6
#define LORA_SYNC_WORD 0xF3   // must match the field node
#define LORA_SPI_FREQ  1E6    // 1 MHz SPI; the default 8 MHz is too fast for jumper wires
bool loraReady = false;
unsigned long lastLoraRetry = 0;
unsigned long lastRadioRestart = 0;
uint32_t radioRestarts = 0;   // times the radio was restarted after silence

// SD card on its OWN SPI bus, so it can never interfere with LoRa
#define SD_SCK  25
#define SD_MISO 26
#define SD_MOSI 27
#define SD_CS   32
SPIClass sdSPI(HSPI);
const char* LOG_FILE = "/base_log.csv";
const char* POS_FILE = "/upload_pos.txt";  // byte offset in LOG_FILE of the first row not yet uploaded
bool sdReady = false;
unsigned long lastSdRetry = 0;
const unsigned long SD_RETRY_INTERVAL = 10000; // retry a missing/failed card every 10 s
uint32_t rowsLogged = 0;

// First run only (no /upload_pos.txt yet): false = start uploading from the rows logged from now on,
// so old bench-test rows don't end up on the website. true = upload everything already on the card.
const bool UPLOAD_EXISTING_ROWS_ON_FIRST_RUN = false;

// LCD (optional)
#define LCD_ADDR 0x27
LiquidCrystal_I2C lcd(LCD_ADDR, 20, 4);
bool lcdPresent = false;

// Latest data from the field node
uint32_t lastSeq = 0;
char  lastTimestamp[20] = "";
float lastTempC   = NAN;
float lastTurbV   = NAN;
float lastTurbNTU = NAN;
float lastPhV     = NAN;
float lastPH      = NAN;
int   lastRssi    = 0;
float lastSnr     = 0;
bool  haveData    = false;

// Link statistics (also your range-test numbers)
uint32_t packetsReceived = 0;
uint32_t packetsLost     = 0;
unsigned long lastPacketTime = 0;
const unsigned long LINK_TIMEOUT = 35000; // ~3 missed packets at a 10 s send interval
bool linkLostReported = false;

unsigned long lastStatusCheck = 0;

// ---------------------------------------------------------------------------------------------
// Upload state, shared between the LoRa loop (core 1) and the upload task (core 0).
// sdLock guards the SD card AND the RAM queue: the SD library is not safe to use from two tasks.
// ---------------------------------------------------------------------------------------------
SemaphoreHandle_t sdLock;

const int ROW_LEN = 112;            // one CSV row, e.g. "2026-12-06 01:20:00,42,28.31,4.171,26,2.462,7.21,-101,6.5"
const int RAM_QUEUE_SIZE = 120;     // readings kept in RAM while the SD card is missing (20 min at 10 s)
char ramQueue[RAM_QUEUE_SIZE][ROW_LEN];
int ramHead = 0, ramCount = 0;
uint32_t ramDropped = 0;            // readings pushed out of a full RAM queue (keeps upload bookkeeping right)

const int UPLOAD_BATCH = 100;       // readings per request (the server allows up to 200)
const unsigned long HEARTBEAT_INTERVAL = 60000;
const unsigned long WIFI_RETRY_INTERVAL = 15000;

enum WebStatus { WEB_NO_WIFI, WEB_OK, WEB_ERROR, WEB_BAD_KEY };
volatile WebStatus webStatus = WEB_NO_WIFI;
WebStatus shownWebStatus = WEB_NO_WIFI;
volatile uint32_t readingsUploaded = 0;

// Root certificate for *.netlify.app (DigiCert Global Root G2, valid until 2038-01-15).
// If uploads fail with a TLS error after Netlify changes certificate authority, replace this
// with the new root (README "Base node firmware" explains how).
const char* ROOT_CA = R"PEM(
-----BEGIN CERTIFICATE-----
MIIDjjCCAnagAwIBAgIQAzrx5qcRqaC7KGSxHQn65TANBgkqhkiG9w0BAQsFADBh
MQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkwFwYDVQQLExB3
d3cuZGlnaWNlcnQuY29tMSAwHgYDVQQDExdEaWdpQ2VydCBHbG9iYWwgUm9vdCBH
MjAeFw0xMzA4MDExMjAwMDBaFw0zODAxMTUxMjAwMDBaMGExCzAJBgNVBAYTAlVT
MRUwEwYDVQQKEwxEaWdpQ2VydCBJbmMxGTAXBgNVBAsTEHd3dy5kaWdpY2VydC5j
b20xIDAeBgNVBAMTF0RpZ2lDZXJ0IEdsb2JhbCBSb290IEcyMIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuzfNNNx7a8myaJCtSnX/RrohCgiN9RlUyfuI
2/Ou8jqJkTx65qsGGmvPrC3oXgkkRLpimn7Wo6h+4FR1IAWsULecYxpsMNzaHxmx
1x7e/dfgy5SDN67sH0NO3Xss0r0upS/kqbitOtSZpLYl6ZtrAGCSYP9PIUkY92eQ
q2EGnI/yuum06ZIya7XzV+hdG82MHauVBJVJ8zUtluNJbd134/tJS7SsVQepj5Wz
tCO7TG1F8PapspUwtP1MVYwnSlcUfIKdzXOS0xZKBgyMUNGPHgm+F6HmIcr9g+UQ
vIOlCsRnKPZzFBQ9RnbDhxSJITRNrw9FDKZJobq7nMWxM4MphQIDAQABo0IwQDAP
BgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBhjAdBgNVHQ4EFgQUTiJUIBiV
5uNu5g/6+rkS7QYXjzkwDQYJKoZIhvcNAQELBQADggEBAGBnKJRvDkhj6zHd6mcY
1Yl9PMWLSn/pvtsrF9+wX3N3KjITOYFnQoQj8kVnNeyIv/iPsGEMNKSuIEyExtv4
NeF22d+mQrvHRAiGfzZ0JFrabA0UWTW98kndth/Jsw1HKj2ZL7tcu7XUIOGZX1NG
Fdtom/DzMNU+MeKNhJ7jitralj41E6Vf8PlwUHBHQRFXGU7Aj64GxJUTFy8bJZ91
8rGOmaFvE7FBcf6IKshPECBV1/MUReXgRPTqh5Uykw7+U0b6LJ3/iyK5S9kJRaTe
pLiaWN0bfVKfjllDiIGknibVb63dDcY3fe0Dkhvld1927jyNxF1WW6LZZm6zNTfl
MrY=
-----END CERTIFICATE-----
)PEM";

void uploadTask(void* param);

void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.printf("iFEED base node %s\n", FIRMWARE_VERSION);

  sdLock = xSemaphoreCreateMutex();

  // Detect the LCD instead of assuming it's there
  Wire.begin(21, 22);
  Wire.beginTransmission(LCD_ADDR);
  lcdPresent = (Wire.endTransmission() == 0);

  if (lcdPresent) {
    lcd.init();
    lcd.backlight();
    lcdLine(0, "iFEED Base Node");
  } else {
    Serial.println("No LCD found at 0x27. Showing data on Serial Monitor only.");
  }

  // SD card on its own bus
  sdSPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);
  sdReady = initSD();
  lcdLine(2, sdReady ? "SD: OK" : "SD: NO CARD");

  // Doesn't freeze if LoRa fails; the loop keeps retrying
  loraReady = initLoRa();
  lcdLine(1, loraReady ? "Waiting for field..." : "LoRa init FAILED");

  lastPacketTime = millis();   // start the silence timer from boot
  lastRadioRestart = millis();

  // Wi-Fi + uploads on core 0 (the core Wi-Fi itself runs on); LoRa and the loop stay on core 1.
  xTaskCreatePinnedToCore(uploadTask, "upload", 16384, NULL, 1, NULL, 0);
}

void loop() {
  // If the radio failed to start, retry every 5 s
  if (!loraReady) {
    if (millis() - lastLoraRetry >= 5000) {
      lastLoraRetry = millis();
      loraReady = initLoRa();
      if (loraReady) lcdLine(1, "Waiting for field...");
    }
  } else {
    int packetSize = LoRa.parsePacket();
    if (packetSize) {
      handlePacket(packetSize);
    }
  }

  // If the card failed or was removed, try to remount it
  if (!sdReady && millis() - lastSdRetry >= SD_RETRY_INTERVAL) {
    lastSdRetry = millis();
    xSemaphoreTake(sdLock, portMAX_DELAY);
    SD.end();
    sdReady = initSD();
    xSemaphoreGive(sdLock);
  }

  // Once a second, check whether the field node has gone quiet, and show upload status changes
  if (millis() - lastStatusCheck >= 1000) {
    lastStatusCheck = millis();
    updateLinkStatus();
    if (webStatus != shownWebStatus) {
      shownWebStatus = webStatus;
      if (haveData && millis() - lastPacketTime <= LINK_TIMEOUT) showSignalRow();
    }
  }
}

// Start (or restart) the radio
bool initLoRa() {
  LoRa.setPins(LORA_SS, LORA_RST, LORA_DIO0);
  LoRa.setSPIFrequency(LORA_SPI_FREQ); // must be set before begin()

  if (!LoRa.begin(LORA_FREQ)) {
    Serial.println("LoRa init FAILED. Check wiring (MISO D19, SCK D18, NSS D5), 3.3V, GND, antenna.");
    return false;
  }

  LoRa.setSyncWord(LORA_SYNC_WORD);
  LoRa.enableCrc();

  Serial.println("LoRa OK. Waiting for field node...");
  return true;
}

void handlePacket(int packetSize) {
  // Copy the packet into a buffer
  char buf[160];
  int len = 0;
  while (LoRa.available() && len < (int)sizeof(buf) - 1) {
    buf[len++] = (char)LoRa.read();
  }
  buf[len] = '\0';
  while (LoRa.available()) LoRa.read(); // discard anything too long

  int rssi = LoRa.packetRssi();
  float snr = LoRa.packetSnr();

  // Expected: IFD,seq,timestamp,temp,turbV,turbNTU,phV,ph  (8 fields)
  char* f[9];
  int n = splitCSV(buf, f, 9);
  if (n != 8 || strcmp(f[0], "IFD") != 0) {
    Serial.printf("Ignored packet (not iFEED or old format): %d bytes, RSSI %d dBm\n", packetSize, rssi);
    return;
  }

  uint32_t seq = strtoul(f[1], NULL, 10);

  // Gaps in the sequence number = packets that never arrived
  if (haveData) {
    if (seq > lastSeq + 1) {
      packetsLost += seq - lastSeq - 1;
    } else if (seq <= lastSeq) {
      Serial.println("Field node restarted (packet counter reset).");
    }
  }
  packetsReceived++;

  lastSeq = seq;
  strncpy(lastTimestamp, f[2], sizeof(lastTimestamp) - 1);
  lastTimestamp[sizeof(lastTimestamp) - 1] = '\0';
  lastTempC   = parseField(f[3]);
  lastTurbV   = parseField(f[4]);
  lastTurbNTU = parseField(f[5]);
  lastPhV     = parseField(f[6]);
  lastPH      = parseField(f[7]);
  lastRssi = rssi;
  lastSnr  = snr;
  lastPacketTime = millis();
  haveData = true;
  linkLostReported = false;

  bool saved = logPacket(seq); // save to SD (or the RAM queue if the card is missing)

  Serial.printf("RX #%lu  %s | %.2f C | %.3f V %.0f NTU | pH %.2f (%.3f V) | RSSI %d dBm | SNR %.1f dB | lost %lu of %lu (%u%%) | %s\n",
                (unsigned long)seq, lastTimestamp, lastTempC, lastTurbV, lastTurbNTU,
                lastPH, lastPhV, rssi, snr, (unsigned long)packetsLost,
                (unsigned long)(packetsReceived + packetsLost), lossPercent(),
                saved ? (sdReady ? "SD: saved" : "SD missing: queued in RAM") : "NOT SAVED");

  showData();
}

// Mount the card and write the CSV header if the file is new
bool initSD() {
  if (!SD.begin(SD_CS, sdSPI, 4000000)) {
    Serial.println("SD init FAILED. Check wiring, card inserted, FAT32 format.");
    return false;
  }

  if (SD.cardType() == CARD_NONE) {
    Serial.println("No SD card inserted.");
    SD.end();
    return false;
  }

  if (!SD.exists(LOG_FILE)) {
    File f = SD.open(LOG_FILE, FILE_WRITE);
    if (f) {
      f.println("timestamp,seq,temperature_c,turbidity_v,turbidity_ntu,ph_v,ph,rssi_dbm,snr_db");
      f.close();
    }
  }

  Serial.printf("SD OK. Logging to %s\n", LOG_FILE);
  return true;
}

// Formats a value for the CSV row, or an empty cell if there's no valid reading
void csvField(char* out, size_t len, float value, int decimals) {
  if (isnan(value)) out[0] = '\0';
  else snprintf(out, len, "%.*f", decimals, value);
}

// Append one row per packet (an empty cell = no valid reading). Without an SD card, the row waits
// in the RAM queue instead, so it can still be uploaded. Returns false only if it was dropped.
bool logPacket(uint32_t seq) {
  char t[16], tv[16], tn[16], pv[16], ph[16];
  csvField(t,  sizeof(t),  lastTempC,   2);
  csvField(tv, sizeof(tv), lastTurbV,   3);
  csvField(tn, sizeof(tn), lastTurbNTU, 0);
  csvField(pv, sizeof(pv), lastPhV,     3);
  csvField(ph, sizeof(ph), lastPH,      2);

  char row[ROW_LEN];
  snprintf(row, sizeof(row), "%s,%lu,%s,%s,%s,%s,%s,%d,%.1f",
           lastTimestamp, (unsigned long)seq, t, tv, tn, pv, ph, lastRssi, lastSnr);

  bool saved = false;
  xSemaphoreTake(sdLock, portMAX_DELAY);
  if (sdReady) {
    File f = SD.open(LOG_FILE, FILE_APPEND);
    if (f) {
      f.println(row);
      f.close(); // close every time, so a power cut loses at most one row
      rowsLogged++;
      saved = true;
    } else {
      Serial.println("SD write failed. Will try to remount.");
      sdReady = false;
    }
  }
  if (!saved) {
    // RAM queue: when full, the oldest reading is dropped to make room
    int slot = (ramHead + ramCount) % RAM_QUEUE_SIZE;
    if (ramCount == RAM_QUEUE_SIZE) {
      ramHead = (ramHead + 1) % RAM_QUEUE_SIZE;
      ramDropped++;
    } else {
      ramCount++;
    }
    strncpy(ramQueue[slot], row, ROW_LEN - 1);
    ramQueue[slot][ROW_LEN - 1] = '\0';
    saved = true;
  }
  xSemaphoreGive(sdLock);
  return saved;
}

void showData() {
  char line[21];

  // Row 1: temperature + pH, e.g. "T:28.4C  pH:7.12"
  char tPart[10], pPart[10];
  if (isnan(lastTempC)) strcpy(tPart, "--");
  else snprintf(tPart, sizeof(tPart), "%.1fC", lastTempC);
  if (isnan(lastPH)) strcpy(pPart, "--");
  else snprintf(pPart, sizeof(pPart), "%.2f", lastPH);
  snprintf(line, sizeof(line), "T:%s  pH:%s", tPart, pPart);
  lcdLine(0, line);

  // Row 2: turbidity
  if (isnan(lastTurbV)) {
    lcdLine(1, "Turb: --");
  } else {
    snprintf(line, sizeof(line), "Turb:%.2fV %5.0fNTU", lastTurbV, lastTurbNTU);
    lcdLine(1, line);
  }

  // Row 3: time of the reading (from the field node's RTC) + packet loss
  const char* timePart = (strlen(lastTimestamp) >= 19) ? lastTimestamp + 11 : "--:--:--";
  snprintf(line, sizeof(line), "At %s L:%u%%", timePart, lossPercent());
  lcdLine(2, line);

  showSignalRow();
}

const char* webLabel() {
  switch (webStatus) {
    case WEB_OK:      return "OK";
    case WEB_BAD_KEY: return "KEY";  // the website rejected DEVICE_KEY (wrong or rotated)
    case WEB_ERROR:   return "ERR";  // server or connection problem; retrying
    default:          return "--";   // no Wi-Fi
  }
}

// Row 4: RSSI + SD + website status, e.g. "R:-101 SD:OK WEB:OK" (SNR is on Serial Monitor)
void showSignalRow() {
  char line[21];
  snprintf(line, sizeof(line), "R:%d SD:%s WEB:%s", lastRssi, sdReady ? "OK" : "NO", webLabel());
  lcdLine(3, line);
}

void updateLinkStatus() {
  unsigned long silentFor = millis() - lastPacketTime;
  if (silentFor <= LINK_TIMEOUT) return;

  // Nothing heard for a while. Restart our own radio in case its settings were
  // corrupted, and repeat every LINK_TIMEOUT for as long as the silence lasts.
  if (loraReady && millis() - lastRadioRestart >= LINK_TIMEOUT) {
    lastRadioRestart = millis();
    radioRestarts++;
    Serial.printf("No packets for %lu s. Restarting receiver radio (restart #%lu).\n",
                  silentFor / 1000, (unsigned long)radioRestarts);
    loraReady = initLoRa();
  }

  if (!haveData) return; // nothing received yet: keep the "Waiting" screen

  char line[21];
  unsigned long secs = silentFor / 1000;
  if (secs < 1000) snprintf(line, sizeof(line), "NO SIG %lus WEB:%s", secs, webLabel());
  else snprintf(line, sizeof(line), "NO SIG %lum WEB:%s", secs / 60, webLabel());
  lcdLine(3, line);

  if (!linkLostReported) {
    Serial.println("WARNING: no packets from the field node. Check power, antenna, distance.");
    linkLostReported = true;
  }
}

// Split "a,b,,d" into fields. Keeps empty fields (strtok would skip them).
int splitCSV(char* s, char* fields[], int maxFields) {
  int n = 0;
  fields[n++] = s;
  while (*s && n < maxFields) {
    if (*s == ',') {
      *s = '\0';
      fields[n++] = s + 1;
    }
    s++;
  }
  return n;
}

// Empty field = no valid reading
float parseField(const char* s) {
  return (*s == '\0') ? NAN : atof(s);
}

unsigned int lossPercent() {
  uint32_t total = packetsReceived + packetsLost;
  return total ? (unsigned int)((packetsLost * 100UL) / total) : 0;
}

// Write one full LCD row, padded with spaces so old text is cleared
void lcdLine(uint8_t row, const char* text) {
  if (!lcdPresent) return;
  char padded[21];
  snprintf(padded, sizeof(padded), "%-20s", text);
  lcd.setCursor(0, row);
  lcd.print(padded);
}

// =============================================================================================
// Upload task (core 0). Everything below runs separately from the LoRa loop.
// =============================================================================================

WiFiClientSecure tls;
uint32_t uploadPos = 0;          // byte offset in LOG_FILE of the first row not uploaded yet
bool uploadPosLoaded = false;
bool bootEventSent = false;
bool clockConfigured = false;
unsigned long lastContact = 0;   // last successful request to the website
unsigned long lastWifiAttempt = 0;

// One HTTPS request. Returns the HTTP status, or a negative number for a connection/TLS error.
int apiRequest(const char* method, const char* path, const String& body, String* response) {
  HTTPClient http;
  String url = String("https://") + API_HOST + "/api/device" + path;
  if (!http.begin(tls, url)) return -1;
  http.setConnectTimeout(10000);
  http.setTimeout(15000);
  http.addHeader("X-Device-Key", DEVICE_KEY);
  int code;
  if (body.length() > 0) {
    http.addHeader("Content-Type", "application/json");
    code = http.sendRequest(method, body);
  } else {
    code = http.sendRequest(method);
  }
  if (response && code > 0) *response = http.getString();
  http.end();
  if (code == 200 || code == 204) lastContact = millis();
  return code;
}

// Reads a number after "key": in a small JSON response, e.g. jsonCount(body, "accepted")
long jsonCount(const String& body, const char* key) {
  String needle = String("\"") + key + "\":";
  int i = body.indexOf(needle);
  return i < 0 ? 0 : body.substring(i + needle.length()).toInt();
}

bool ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!clockConfigured) {
      configTime(0, 0, "pool.ntp.org", "time.google.com"); // UTC, only used for the boot event
      clockConfigured = true;
    }
    return true;
  }
  if (lastWifiAttempt == 0 || millis() - lastWifiAttempt >= WIFI_RETRY_INTERVAL) {
    lastWifiAttempt = millis();
    Serial.printf("Wi-Fi: connecting to %s...\n", WIFI_SSID);
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
  return false;
}

// Loads (or, on the very first run, creates) the upload position. Caller holds sdLock.
void loadUploadPos() {
  File f = SD.open(POS_FILE, FILE_READ);
  if (f) {
    f.setTimeout(0); // don't wait for more bytes at the end of the file
    uploadPos = (uint32_t)f.readStringUntil('\n').toInt();
    f.close();
  } else {
    File log = SD.open(LOG_FILE, FILE_READ);
    uploadPos = (!UPLOAD_EXISTING_ROWS_ON_FIRST_RUN && log) ? (uint32_t)log.size() : 0;
    if (log) log.close();
    saveUploadPos(uploadPos);
    Serial.printf("Upload: first run, starting at byte %lu of %s\n", (unsigned long)uploadPos, LOG_FILE);
  }
  uploadPosLoaded = true;
}

// Caller holds sdLock.
void saveUploadPos(uint32_t pos) {
  File f = SD.open(POS_FILE, FILE_WRITE); // FILE_WRITE replaces the file on ESP32
  if (f) {
    f.println(pos);
    f.close();
  }
}

// Builds a JSON batch from the SD log. Returns the number of readings; *nextPos is where the next
// batch starts (rows skipped as unreadable are included, so they're never retried). Caller holds sdLock.
int readSdBatch(String& json, uint32_t* nextPos, bool* moreLeft) {
  *moreLeft = false;
  File f = SD.open(LOG_FILE, FILE_READ);
  if (!f) return 0;
  f.setTimeout(0); // read what's there; never wait at the end of the file
  if (uploadPos > f.size()) {
    Serial.println("Upload: the log file is smaller than the saved position (replaced?). Starting over.");
    uploadPos = 0;
  }
  f.seek(uploadPos);

  int count = 0;
  bool partialRow = false;
  uint32_t pos = uploadPos;
  char row[ROW_LEN + 8];
  char item[220];
  while (count < UPLOAD_BATCH && f.available()) {
    uint32_t start = f.position();
    size_t n = f.readBytesUntil('\n', row, sizeof(row) - 1);
    row[n] = '\0';
    uint32_t consumed = f.position() - start;
    bool complete = consumed > n; // the '\n' was read too
    if (!complete) {
      if (n == sizeof(row) - 1) {
        // Longer than any real row: corrupt. Skip to the end of that line.
        while (f.available() && f.read() != '\n') {}
        pos = f.position();
        continue;
      }
      partialRow = true;
      break; // the last row is still being written (or was cut by a power loss): leave it for later
    }
    pos = f.position();
    if (!csvRowToJson(row, item, sizeof(item))) continue; // header or unreadable row: skip it
    json += count ? "," : "";
    json += item;
    count++;
  }
  *moreLeft = !partialRow && f.available() > 0;
  f.close();
  *nextPos = pos;
  return count;
}

// Removes the readings just sent from the head of the RAM queue. Any that a full queue already pushed
// out while the request was in flight are gone already, so only the rest are removed. Caller holds sdLock.
void ramRemoveSent(int taken, uint32_t droppedBefore) {
  int alreadyGone = (int)min((uint32_t)taken, ramDropped - droppedBefore);
  int remove = min(taken - alreadyGone, ramCount);
  ramHead = (ramHead + remove) % RAM_QUEUE_SIZE;
  ramCount -= remove;
}

// Uploads one batch of readings. Returns the HTTP status (200 = sent), 0 if there was nothing to send.
int uploadReadings(bool* moreLeft) {
  *moreLeft = false;
  String json;
  json.reserve(UPLOAD_BATCH * 190 + 32);
  json = "{\"readings\":[";

  bool fromRam = false;
  int count = 0, ramTaken = 0;
  uint32_t droppedBefore = 0;
  uint32_t nextPos = uploadPos;
  char item[220];
  char row[ROW_LEN];

  xSemaphoreTake(sdLock, portMAX_DELAY);
  if (ramCount > 0) {
    // Readings that arrived while the SD card was missing go first
    fromRam = true;
    droppedBefore = ramDropped;
    for (ramTaken = 0; ramTaken < ramCount && count < UPLOAD_BATCH; ramTaken++) {
      strncpy(row, ramQueue[(ramHead + ramTaken) % RAM_QUEUE_SIZE], ROW_LEN);
      if (!csvRowToJson(row, item, sizeof(item))) continue;
      json += count ? "," : "";
      json += item;
      count++;
    }
    *moreLeft = ramTaken < ramCount || sdReady;
  } else if (sdReady) {
    if (!uploadPosLoaded) loadUploadPos();
    count = readSdBatch(json, &nextPos, moreLeft);
  }
  xSemaphoreGive(sdLock);

  if (count == 0) {
    // Nothing valid to send, but skip past any unreadable rows so they aren't re-read forever
    xSemaphoreTake(sdLock, portMAX_DELAY);
    if (fromRam) ramRemoveSent(ramTaken, droppedBefore);
    else if (nextPos != uploadPos) { uploadPos = nextPos; saveUploadPos(uploadPos); }
    xSemaphoreGive(sdLock);
    return 0;
  }
  json += "]}";

  String response;
  int code = apiRequest("POST", "/readings", json, &response);

  if (code == 200 || code == 400 || code == 413) {
    // 200: stored. 400/413: the server will never accept this batch; resending can't help (device-api.md)
    if (code == 200) {
      readingsUploaded += count;
      Serial.printf("Upload: %d readings -> accepted %ld, duplicates %ld, rejected %ld\n", count,
                    jsonCount(response, "accepted"), jsonCount(response, "duplicates"), jsonCount(response, "rejected"));
      if (jsonCount(response, "rejected") > 0) {
        Serial.println("Upload: some readings were rejected as being in the future. Check the field node's RTC time.");
      }
    } else {
      Serial.printf("Upload: batch refused (%d) and dropped: %s\n", code, response.c_str());
    }
    xSemaphoreTake(sdLock, portMAX_DELAY);
    if (fromRam) ramRemoveSent(ramTaken, droppedBefore);
    else { uploadPos = nextPos; saveUploadPos(uploadPos); }
    xSemaphoreGive(sdLock);
  }
  return code;
}

// Returns the HTTP status, or 0 if the clock isn't synced yet.
int sendBootEvent() {
  time_t now = time(nullptr);
  if (now < 1700000000) return 0; // clock not synced from NTP yet; try again next round
  String body = String("{\"events\":[{\"ts\":") + (unsigned long)now +
                ",\"type\":\"boot\",\"firmwareVersion\":\"" FIRMWARE_VERSION "\"}]}";
  int code = apiRequest("POST", "/events", body, nullptr);
  if (code == 200) {
    bootEventSent = true;
    Serial.println("Website: boot event sent (firmware version shows under Diagnostics).");
  }
  return code;
}

void setWebStatusFromCode(int code) {
  if (code == 200 || code == 204) {
    webStatus = WEB_OK;
  } else if (code == 401) {
    webStatus = WEB_BAD_KEY;
    Serial.println("Website: 401, DEVICE_KEY is wrong or was rotated. Update secrets.h.");
  } else {
    webStatus = WEB_ERROR;
    if (code == 403) Serial.println("Website: 403, API_HOST must be the Netlify address, not the Render one.");
    else if (code < 0) Serial.printf("Website: connection failed (%s)\n", HTTPClient::errorToString(code).c_str());
    else Serial.printf("Website: HTTP %d, will retry\n", code);
  }
}

void uploadTask(void* param) {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  tls.setCACert(ROOT_CA);
  unsigned long backoffMs = 0;

  for (;;) {
    if (!ensureWifi()) {
      webStatus = WEB_NO_WIFI;
      vTaskDelay(pdMS_TO_TICKS(1000));
      continue;
    }

    if (!bootEventSent) {
      int bootCode = sendBootEvent();
      if (bootCode != 0) setWebStatusFromCode(bootCode);
    }

    bool moreLeft = false;
    int code = uploadReadings(&moreLeft);
    if (code == 0 && millis() - lastContact >= HEARTBEAT_INTERVAL) {
      code = apiRequest("GET", "/ping", "", nullptr); // nothing to upload: just say "still here"
    }
    if (code != 0) setWebStatusFromCode(code);

    unsigned long waitMs;
    if (code == 401) {
      waitMs = 60000;                       // wrong key: no point hammering the server
    } else if (code == 0 || code == 200 || code == 204 || code == 400 || code == 413) {
      backoffMs = 0;
      waitMs = moreLeft ? 1000 : 5000;      // catch up quickly on a backlog, otherwise check every 5 s
    } else {
      // Network error, 5xx or 429: keep the data, back off 10 s -> 20 s -> 40 s -> 60 s
      backoffMs = backoffMs == 0 ? 10000 : min(backoffMs * 2, 60000UL);
      waitMs = backoffMs;
    }
    vTaskDelay(pdMS_TO_TICKS(waitMs));
  }
}
