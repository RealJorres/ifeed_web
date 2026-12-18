#include <SPI.h>
#include <LoRa.h>
#include <SD.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>

#include "secrets.h"
#include "upload_format.h"

#define FIRMWARE_VERSION "base-1.0.0"

#define LORA_SS        5
#define LORA_RST       14
#define LORA_DIO0      2
#define LORA_FREQ      433E6
#define LORA_SYNC_WORD 0xF3
#define LORA_SPI_FREQ  1E6
bool loraReady = false;
unsigned long lastLoraRetry = 0;
unsigned long lastRadioRestart = 0;
uint32_t radioRestarts = 0;

#define SD_SCK  25
#define SD_MISO 26
#define SD_MOSI 27
#define SD_CS   32
SPIClass sdSPI(HSPI);
const char* LOG_FILE = "/base_log.csv";
const char* POS_FILE = "/upload_pos.txt";
bool sdReady = false;
unsigned long lastSdRetry = 0;
const unsigned long SD_RETRY_INTERVAL = 10000;
uint32_t rowsLogged = 0;

const bool UPLOAD_EXISTING_ROWS_ON_FIRST_RUN = false;

#define LCD_ADDR 0x27
LiquidCrystal_I2C lcd(LCD_ADDR, 20, 4);
bool lcdPresent = false;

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

uint32_t packetsReceived = 0;
uint32_t packetsLost     = 0;
unsigned long lastPacketTime = 0;
const unsigned long LINK_TIMEOUT = 35000;
bool linkLostReported = false;

unsigned long lastStatusCheck = 0;

SemaphoreHandle_t sdLock;

const int ROW_LEN = 112;
const int RAM_QUEUE_SIZE = 120;
char ramQueue[RAM_QUEUE_SIZE][ROW_LEN];
int ramHead = 0, ramCount = 0;
uint32_t ramDropped = 0;

const int UPLOAD_BATCH = 100;
const unsigned long HEARTBEAT_INTERVAL = 60000;
const unsigned long WIFI_RETRY_INTERVAL = 15000;

enum WebStatus { WEB_NO_WIFI, WEB_OK, WEB_ERROR, WEB_BAD_KEY };
volatile WebStatus webStatus = WEB_NO_WIFI;
WebStatus shownWebStatus = WEB_NO_WIFI;
volatile uint32_t readingsUploaded = 0;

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

  sdSPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);
  sdReady = initSD();
  lcdLine(2, sdReady ? "SD: OK" : "SD: NO CARD");

  loraReady = initLoRa();
  lcdLine(1, loraReady ? "Waiting for field..." : "LoRa init FAILED");

  lastPacketTime = millis();
  lastRadioRestart = millis();

  xTaskCreatePinnedToCore(uploadTask, "upload", 16384, NULL, 1, NULL, 0);
}

void loop() {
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

  if (!sdReady && millis() - lastSdRetry >= SD_RETRY_INTERVAL) {
    lastSdRetry = millis();
    xSemaphoreTake(sdLock, portMAX_DELAY);
    SD.end();
    sdReady = initSD();
    xSemaphoreGive(sdLock);
  }

  if (millis() - lastStatusCheck >= 1000) {
    lastStatusCheck = millis();
    updateLinkStatus();
    if (webStatus != shownWebStatus) {
      shownWebStatus = webStatus;
      if (haveData && millis() - lastPacketTime <= LINK_TIMEOUT) showSignalRow();
    }
  }
}

bool initLoRa() {
  LoRa.setPins(LORA_SS, LORA_RST, LORA_DIO0);
  LoRa.setSPIFrequency(LORA_SPI_FREQ);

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
  char buf[160];
  int len = 0;
  while (LoRa.available() && len < (int)sizeof(buf) - 1) {
    buf[len++] = (char)LoRa.read();
  }
  buf[len] = '\0';
  while (LoRa.available()) LoRa.read();

  int rssi = LoRa.packetRssi();
  float snr = LoRa.packetSnr();

  char* f[9];
  int n = splitCSV(buf, f, 9);
  if (n != 8 || strcmp(f[0], "IFD") != 0) {
    Serial.printf("Ignored packet (not iFEED or old format): %d bytes, RSSI %d dBm\n", packetSize, rssi);
    return;
  }

  uint32_t seq = strtoul(f[1], NULL, 10);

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

  bool saved = logPacket(seq);

  Serial.printf("RX #%lu  %s | %.2f C | %.3f V %.0f NTU | pH %.2f (%.3f V) | RSSI %d dBm | SNR %.1f dB | lost %lu of %lu (%u%%) | %s\n",
                (unsigned long)seq, lastTimestamp, lastTempC, lastTurbV, lastTurbNTU,
                lastPH, lastPhV, rssi, snr, (unsigned long)packetsLost,
                (unsigned long)(packetsReceived + packetsLost), lossPercent(),
                saved ? (sdReady ? "SD: saved" : "SD missing: queued in RAM") : "NOT SAVED");

  showData();
}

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

void csvField(char* out, size_t len, float value, int decimals) {
  if (isnan(value)) out[0] = '\0';
  else snprintf(out, len, "%.*f", decimals, value);
}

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
      f.close();
      rowsLogged++;
      saved = true;
    } else {
      Serial.println("SD write failed. Will try to remount.");
      sdReady = false;
    }
  }
  if (!saved) {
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

  char tPart[10], pPart[10];
  if (isnan(lastTempC)) strcpy(tPart, "--");
  else snprintf(tPart, sizeof(tPart), "%.1fC", lastTempC);
  if (isnan(lastPH)) strcpy(pPart, "--");
  else snprintf(pPart, sizeof(pPart), "%.2f", lastPH);
  snprintf(line, sizeof(line), "T:%s  pH:%s", tPart, pPart);
  lcdLine(0, line);

  if (isnan(lastTurbV)) {
    lcdLine(1, "Turb: --");
  } else {
    snprintf(line, sizeof(line), "Turb:%.2fV %5.0fNTU", lastTurbV, lastTurbNTU);
    lcdLine(1, line);
  }

  const char* timePart = (strlen(lastTimestamp) >= 19) ? lastTimestamp + 11 : "--:--:--";
  snprintf(line, sizeof(line), "At %s L:%u%%", timePart, lossPercent());
  lcdLine(2, line);

  showSignalRow();
}

const char* webLabel() {
  switch (webStatus) {
    case WEB_OK:      return "OK";
    case WEB_BAD_KEY: return "KEY";
    case WEB_ERROR:   return "ERR";
    default:          return "--";
  }
}

void showSignalRow() {
  char line[21];
  snprintf(line, sizeof(line), "R:%d SD:%s WEB:%s", lastRssi, sdReady ? "OK" : "NO", webLabel());
  lcdLine(3, line);
}

void updateLinkStatus() {
  unsigned long silentFor = millis() - lastPacketTime;
  if (silentFor <= LINK_TIMEOUT) return;

  if (loraReady && millis() - lastRadioRestart >= LINK_TIMEOUT) {
    lastRadioRestart = millis();
    radioRestarts++;
    Serial.printf("No packets for %lu s. Restarting receiver radio (restart #%lu).\n",
                  silentFor / 1000, (unsigned long)radioRestarts);
    loraReady = initLoRa();
  }

  if (!haveData) return;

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

float parseField(const char* s) {
  return (*s == '\0') ? NAN : atof(s);
}

unsigned int lossPercent() {
  uint32_t total = packetsReceived + packetsLost;
  return total ? (unsigned int)((packetsLost * 100UL) / total) : 0;
}

void lcdLine(uint8_t row, const char* text) {
  if (!lcdPresent) return;
  char padded[21];
  snprintf(padded, sizeof(padded), "%-20s", text);
  lcd.setCursor(0, row);
  lcd.print(padded);
}

WiFiClientSecure tls;
uint32_t uploadPos = 0;
bool uploadPosLoaded = false;
bool bootEventSent = false;
bool clockConfigured = false;
unsigned long lastContact = 0;
unsigned long lastWifiAttempt = 0;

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

long jsonCount(const String& body, const char* key) {
  String needle = String("\"") + key + "\":";
  int i = body.indexOf(needle);
  return i < 0 ? 0 : body.substring(i + needle.length()).toInt();
}

bool ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!clockConfigured) {
      configTime(0, 0, "pool.ntp.org", "time.google.com");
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

void loadUploadPos() {
  File f = SD.open(POS_FILE, FILE_READ);
  if (f) {
    f.setTimeout(0);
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

void saveUploadPos(uint32_t pos) {
  File f = SD.open(POS_FILE, FILE_WRITE);
  if (f) {
    f.println(pos);
    f.close();
  }
}

int readSdBatch(String& json, uint32_t* nextPos, bool* moreLeft) {
  *moreLeft = false;
  File f = SD.open(LOG_FILE, FILE_READ);
  if (!f) return 0;
  f.setTimeout(0);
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
    bool complete = consumed > n;
    if (!complete) {
      if (n == sizeof(row) - 1) {
        while (f.available() && f.read() != '\n') {}
        pos = f.position();
        continue;
      }
      partialRow = true;
      break;
    }
    pos = f.position();
    if (!csvRowToJson(row, item, sizeof(item))) continue;
    json += count ? "," : "";
    json += item;
    count++;
  }
  *moreLeft = !partialRow && f.available() > 0;
  f.close();
  *nextPos = pos;
  return count;
}

void ramRemoveSent(int taken, uint32_t droppedBefore) {
  int alreadyGone = (int)min((uint32_t)taken, ramDropped - droppedBefore);
  int remove = min(taken - alreadyGone, ramCount);
  ramHead = (ramHead + remove) % RAM_QUEUE_SIZE;
  ramCount -= remove;
}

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

int sendBootEvent() {
  time_t now = time(nullptr);
  if (now < 1700000000) return 0;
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
      code = apiRequest("GET", "/ping", "", nullptr);
    }
    if (code != 0) setWebStatusFromCode(code);

    unsigned long waitMs;
    if (code == 401) {
      waitMs = 60000;
    } else if (code == 0 || code == 200 || code == 204 || code == 400 || code == 413) {
      backoffMs = 0;
      waitMs = moreLeft ? 1000 : 5000;
    } else {
      backoffMs = backoffMs == 0 ? 10000 : min(backoffMs * 2, 60000UL);
      waitMs = backoffMs;
    }
    vTaskDelay(pdMS_TO_TICKS(waitMs));
  }
}
