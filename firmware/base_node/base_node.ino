#include <SPI.h>
#include <LoRa.h>
#include <SD.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <time.h>

#define FIRMWARE_VERSION "base-1.2.0"
#define API_HOST         "ifeed.netlify.app"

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

enum WebStatus { WEB_NOT_SET, WEB_NO_WIFI, WEB_OK, WEB_ERROR, WEB_BAD_KEY };
volatile WebStatus webStatus = WEB_NOT_SET;
WebStatus shownWebStatus = WEB_NOT_SET;
volatile uint32_t readingsUploaded = 0;

const size_t DEVICE_KEY_LEN = 43;
Preferences prefs;
SemaphoreHandle_t settingsLock;
TaskHandle_t uploadTaskHandle = NULL;
char wifiSsid[33]  = "";
char wifiPass[65]  = "";
char deviceKey[DEVICE_KEY_LEN + 1] = "";
volatile bool wifiChanged = false;

char atLine[160];
size_t atLen = 0;
bool atTooLong = false;
unsigned long lastSerialChar = 0;
const unsigned long AT_IDLE_MS = 1000;

WiFiClientSecure tls;
uint32_t uploadPos = 0;
bool bootEventSent = false;
bool clockConfigured = false;
bool wifiWasConnected = false;
unsigned long lastContact = 0;
unsigned long lastWifiAttempt = 0;

const int COMMAND_ID_LEN = 36;
const unsigned long COMMAND_POLL_INTERVAL = 10000;
const unsigned long COMMAND_RESEND_INTERVAL = 1700;
const unsigned long READINGS_INTERVAL = 30000;
const unsigned long REPLY_DELAY_MS = 120;
unsigned long radioBusyUntil = 0;

struct FeedCommand {
  bool     active;
  char     id[COMMAND_ID_LEN + 1];
  int      portionG;
  uint32_t expiresAt;
};
FeedCommand command = {};
unsigned long lastCommandSend = 0;
volatile bool fieldLinkUp = false;

enum ReportState { REPORT_FREE, REPORT_WAITING, REPORT_DONE };
struct FeedReport {
  ReportState state;
  uint32_t    id;
  char        kind;
  uint32_t    ts;
  int         portionG;
  int         dispensedG;
  char        commandId[COMMAND_ID_LEN + 1];
  int         result;
  unsigned long doneAt;
};
const int REPORT_SLOTS = 8;
FeedReport reports[REPORT_SLOTS] = {};
SemaphoreHandle_t feedLock;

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
  settingsLock = xSemaphoreCreateMutex();
  feedLock = xSemaphoreCreateMutex();
  loadSettings();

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

  xTaskCreatePinnedToCore(uploadTask, "upload", 16384, NULL, 1, &uploadTaskHandle, 0);
  Serial.println("Type AT+HELP for the Wi-Fi and website setup commands.");
}

void loop() {
  readSerialCommands();

  if (!loraReady) {
    if (millis() - lastLoraRetry >= 5000) {
      lastLoraRetry = millis();
      loraReady = initLoRa();
      if (loraReady) lcdLine(1, "Waiting for field...");
    }
  } else if (radioFree()) {
    int packetSize = LoRa.parsePacket();
    if (packetSize) {
      handlePacket(packetSize);
    }
    sendToField();
  }
  fieldLinkUp = loraReady && haveData && millis() - lastPacketTime <= LINK_TIMEOUT;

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
  if (n == 2 && strcmp(f[0], "IFK") == 0) {
    commandReceived(f[1]);
    return;
  }
  if (n == 8 && strcmp(f[0], "IFR") == 0) {
    handleFeedReport(f);
    return;
  }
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

uint32_t airtimeMs(size_t len) {
  const uint32_t symbols = 8 + (8 * len + 16 + 27) / 28 * 5;
  return (symbols * 1024 + 12544) / 1000 + 1;
}

bool radioFree() { return (long)(millis() - radioBusyUntil) >= 0; }

bool transmit(const char* packet) {
  if (!LoRa.beginPacket()) {
    Serial.println("LoRa stuck while sending. Restarting the radio.");
    loraReady = initLoRa();
    return false;
  }
  LoRa.print(packet);
  LoRa.endPacket(true);
  radioBusyUntil = millis() + airtimeMs(strlen(packet)) + 20;
  return true;
}

void sendToField() {
  if (!radioFree()) return;
  char packet[80] = "";

  xSemaphoreTake(feedLock, portMAX_DELAY);
  for (int i = 0; i < REPORT_SLOTS; i++) {
    if (reports[i].state != REPORT_DONE || millis() - reports[i].doneAt < REPLY_DELAY_MS) continue;
    snprintf(packet, sizeof(packet), "IFA,%lu", (unsigned long)reports[i].id);
    reports[i].state = REPORT_FREE;
    break;
  }
  if (packet[0] == '\0' && command.active) {
    if ((uint32_t)time(nullptr) >= command.expiresAt) {
      command.active = false;
      Serial.println("Feed Now: no answer from the field node in time. Check the cage before feeding again.");
    } else if (millis() - lastCommandSend >= COMMAND_RESEND_INTERVAL) {
      lastCommandSend = millis();
      snprintf(packet, sizeof(packet), "IFC,%s,%d,%lu", command.id, command.portionG, (unsigned long)command.expiresAt);
    }
  }
  xSemaphoreGive(feedLock);

  if (packet[0] != '\0') transmit(packet);
}

void commandReceived(const char* id) {
  xSemaphoreTake(feedLock, portMAX_DELAY);
  const bool matches = command.active && strcmp(command.id, id) == 0;
  if (matches) command.active = false;
  xSemaphoreGive(feedLock);
  if (matches) Serial.println("Feed Now: the field node has the command.");
}

void handleFeedReport(char* f[]) {
  FeedReport report = {};
  report.state = REPORT_WAITING;
  report.id = strtoul(f[1], NULL, 10);
  report.kind = f[2][0];
  report.portionG = atoi(f[4]);
  report.dispensedG = f[5][0] == '\0' ? -1 : atoi(f[5]);
  strlcpy(report.commandId, f[6], sizeof(report.commandId));
  report.result = atoi(f[7]);
  const bool validTime = manilaTimestampToUnix(f[3], &report.ts);
  const bool fromWeb = report.kind == 'W';
  if (!fromWeb && report.kind != 'S' && report.kind != 'B') return;
  if (fromWeb && strlen(report.commandId) != COMMAND_ID_LEN) return;
  if (fromWeb) commandReceived(report.commandId);

  bool isNew = false;
  xSemaphoreTake(feedLock, portMAX_DELAY);
  int slot = -1;
  for (int i = 0; i < REPORT_SLOTS; i++) {
    if (reports[i].state != REPORT_FREE && reports[i].id == report.id) { slot = -2; break; }
    if (reports[i].state == REPORT_FREE && slot == -1) slot = i;
  }
  if (slot >= 0) {
    if (!fromWeb && !validTime) {
      report.state = REPORT_DONE;
      report.doneAt = millis();
    }
    reports[slot] = report;
    isNew = true;
  }
  xSemaphoreGive(feedLock);

  if (!isNew) return;
  if (!fromWeb && !validTime) {
    Serial.println("Feeding record dropped: the field node's clock is not set.");
    return;
  }
  Serial.printf("Feeding record #%lu from the field node: %s, %s\n", (unsigned long)report.id,
                fromWeb ? "Feed Now" : report.kind == 'S' ? "schedule" : "button", feedResultText(report.result));
  xTaskNotifyGive(uploadTaskHandle);
}

const char* feedResultText(int result) {
  switch (result) {
    case 0:  return "completed";
    case 1:  return "the feeder's flow rate has not been measured yet";
    case 2:  return "that amount would keep the gate open too long";
    case 3:  return "the feeder was already feeding";
    case 4:  return "the feeder is being tested or calibrated at the cage";
    case 5:  return "the command reached the cage too late";
    case 6:  return "the feeder's clock is wrong";
    case 7:  return "that amount is not allowed";
    case 8:  return "feeding was stopped at the cage";
    case 9:  return "the feeder could not save the command";
    default: return "unknown problem at the feeder";
  }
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
  loadUploadPos();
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
    case WEB_NOT_SET: return "SET";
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

void loadSettings() {
  prefs.begin("ifeed", false);
  prefs.getString("ssid", wifiSsid, sizeof(wifiSsid));
  prefs.getString("pass", wifiPass, sizeof(wifiPass));
  prefs.getString("key", deviceKey, sizeof(deviceKey));
}

bool saveSetting(const char* name, const char* value) {
  prefs.putString(name, value);
  return prefs.getString(name, "") == value;
}

void readSerialCommands() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    lastSerialChar = millis();
    if (c == '\r' || c == '\n') {
      finishCommand();
    } else if (atLen < sizeof(atLine) - 1) {
      atLine[atLen++] = c;
    } else {
      atTooLong = true;
    }
  }
  if (atLen > 0 && millis() - lastSerialChar >= AT_IDLE_MS) finishCommand();
}

void finishCommand() {
  atLine[atLen] = '\0';
  if (atTooLong) Serial.println("ERROR: that line is too long.");
  else if (atLen > 0) runCommand(atLine);
  memset(atLine, 0, sizeof(atLine));
  atLen = 0;
  atTooLong = false;
}

void runCommand(char* line) {
  while (*line == ' ') line++;
  size_t len = strlen(line);
  while (len > 0 && line[len - 1] == ' ') line[--len] = '\0';

  if (strcasecmp(line, "AT") == 0) Serial.println("OK");
  else if (strncasecmp(line, "AT+WIFI=", 8) == 0) setWifi(line + 8);
  else if (strncasecmp(line, "AT+KEY=", 7) == 0) setDeviceKey(line + 7);
  else if (strcasecmp(line, "AT+STATUS") == 0) printStatus();
  else if (strcasecmp(line, "AT+HELP") == 0) printHelp();
  else Serial.println("ERROR: unknown command. Type AT+HELP.");
}

bool parseWifi(char* args, const char** ssid, const char** pass) {
  *pass = "";
  if (args[0] == '"') {
    char* end = strstr(args + 1, "\",");
    *ssid = args + 1;
    if (end) {
      *end = '\0';
      *pass = end + 2;
    } else {
      size_t len = strlen(args);
      if (len < 2 || args[len - 1] != '"') return false;
      args[len - 1] = '\0';
    }
  } else {
    *ssid = args;
    char* comma = strchr(args, ',');
    if (comma) {
      *comma = '\0';
      *pass = comma + 1;
    }
  }

  char* p = (char*)*pass;
  size_t passLen = strlen(p);
  if (passLen >= 2 && p[0] == '"' && p[passLen - 1] == '"') {
    p[passLen - 1] = '\0';
    *pass = p + 1;
    passLen -= 2;
  }
  size_t ssidLen = strlen(*ssid);
  return ssidLen >= 1 && ssidLen <= 32 && (passLen == 0 || (passLen >= 8 && passLen <= 64));
}

void setWifi(char* args) {
  const char* ssid;
  const char* pass;
  if (!parseWifi(args, &ssid, &pass)) {
    Serial.println("ERROR: use AT+WIFI=\"name\",\"password\". The password needs at least 8 characters.");
    return;
  }
  bool saved = saveSetting("ssid", ssid) && saveSetting("pass", pass);
  xSemaphoreTake(settingsLock, portMAX_DELAY);
  strlcpy(wifiSsid, ssid, sizeof(wifiSsid));
  strlcpy(wifiPass, pass, sizeof(wifiPass));
  xSemaphoreGive(settingsLock);
  wifiChanged = true;
  xTaskNotifyGive(uploadTaskHandle);
  Serial.println(saved ? "OK: Wi-Fi saved." : "ERROR: could not save. This Wi-Fi works only until restart.");
}

void setDeviceKey(const char* key) {
  size_t len = strlen(key);
  bool valid = len == DEVICE_KEY_LEN;
  for (size_t i = 0; i < len && valid; i++) {
    valid = isalnum((unsigned char)key[i]) || key[i] == '-' || key[i] == '_';
  }
  if (!valid) {
    Serial.printf("ERROR: the device key is %u letters, numbers, - or _. You entered %u characters.\n",
                  (unsigned)DEVICE_KEY_LEN, (unsigned)len);
    return;
  }
  bool saved = saveSetting("key", key);
  xSemaphoreTake(settingsLock, portMAX_DELAY);
  strlcpy(deviceKey, key, sizeof(deviceKey));
  xSemaphoreGive(settingsLock);
  xTaskNotifyGive(uploadTaskHandle);
  Serial.println(saved ? "OK: device key saved." : "ERROR: could not save. This key works only until restart.");
}

const char* webStatusText() {
  switch (webStatus) {
    case WEB_OK:      return "connected";
    case WEB_BAD_KEY: return "device key refused";
    case WEB_ERROR:   return "connection problem, retrying";
    case WEB_NOT_SET: return "setup not finished";
    default:          return "waiting for Wi-Fi";
  }
}

void printStatus() {
  bool connected = WiFi.status() == WL_CONNECTED;
  Serial.printf("Firmware:   %s\n", FIRMWARE_VERSION);
  Serial.printf("Wi-Fi:      %s (%s)\n", wifiSsid[0] ? wifiSsid : "not set", connected ? "connected" : "not connected");
  Serial.printf("Device key: %s\n", deviceKey[0] ? "saved" : "not set");
  Serial.printf("Website:    https://%s (%s)\n", API_HOST, webStatusText());
  Serial.printf("Uploaded:   %lu readings since start\n", (unsigned long)readingsUploaded);
  Serial.printf("SD card:    %s\n", sdReady ? "OK" : "not working");
  Serial.printf("LoRa:       %s, %lu packets received\n", loraReady ? "OK" : "not working", (unsigned long)packetsReceived);
}

void printHelp() {
  Serial.println("AT+WIFI=\"name\",\"password\"  save the Wi-Fi network");
  Serial.println("AT+KEY=your-device-key      save the website's device key");
  Serial.println("AT+STATUS                   show Wi-Fi, website, SD and LoRa status");
}

const int32_t FIELD_RTC_UTC_OFFSET_SEC = 8 * 3600;

int32_t daysFromCivil(int y, int m, int d) {
  y -= m <= 2;
  const int era = (y >= 0 ? y : y - 399) / 400;
  const int yoe = y - era * 400;
  const int doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
  const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + doe - 719468;
}

bool manilaTimestampToUnix(const char* text, uint32_t* unixOut) {
  int y, mo, d, h, mi, s;
  if (sscanf(text, "%4d-%2d-%2d %2d:%2d:%2d", &y, &mo, &d, &h, &mi, &s) != 6) return false;
  if (y < 2024 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return false;
  if (h < 0 || mi < 0 || s < 0) return false;
  const int64_t local = (int64_t)daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60 + s;
  *unixOut = (uint32_t)(local - FIELD_RTC_UTC_OFFSET_SEC);
  return true;
}

void jsonNumber(char* out, size_t outLen, const char* cell, int decimals) {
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

bool csvRowToJson(char* row, char* out, size_t outLen) {
  size_t len = strlen(row);
  while (len > 0 && (row[len - 1] == '\r' || row[len - 1] == '\n')) row[--len] = '\0';

  char* f[10];
  if (splitCSV(row, f, 10) != 9) return false;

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

int apiRequest(const char* method, const char* path, const String& body, String* response) {
  char key[sizeof(deviceKey)];
  xSemaphoreTake(settingsLock, portMAX_DELAY);
  memcpy(key, deviceKey, sizeof(key));
  xSemaphoreGive(settingsLock);

  HTTPClient http;
  String url = String("https://") + API_HOST + "/api/device" + path;
  if (!http.begin(tls, url)) return -1;
  http.setConnectTimeout(10000);
  http.setTimeout(15000);
  http.addHeader("X-Device-Key", key);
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
  if (wifiChanged) {
    wifiChanged = false;
    lastWifiAttempt = 0;
    wifiWasConnected = false;
    WiFi.disconnect();
  } else if (WiFi.status() == WL_CONNECTED) {
    if (!wifiWasConnected) {
      wifiWasConnected = true;
      Serial.printf("Wi-Fi: connected, IP %s, signal %d dBm\n", WiFi.localIP().toString().c_str(), (int)WiFi.RSSI());
    }
    if (!clockConfigured) {
      configTime(0, 0, "pool.ntp.org", "time.google.com");
      clockConfigured = true;
    }
    return true;
  }

  if (wifiWasConnected) {
    wifiWasConnected = false;
    Serial.println("Wi-Fi: connection lost. Readings are kept and sent later.");
  }
  if (lastWifiAttempt == 0 || millis() - lastWifiAttempt >= WIFI_RETRY_INTERVAL) {
    if (lastWifiAttempt != 0) {
      Serial.println(WiFi.status() == WL_NO_SSID_AVAIL
                       ? "Wi-Fi: network not found. Check the name; the ESP32 only sees 2.4 GHz networks."
                       : "Wi-Fi: could not connect. Check the password and the distance to the router.");
    }
    char ssid[sizeof(wifiSsid)], pass[sizeof(wifiPass)];
    xSemaphoreTake(settingsLock, portMAX_DELAY);
    memcpy(ssid, wifiSsid, sizeof(ssid));
    memcpy(pass, wifiPass, sizeof(pass));
    xSemaphoreGive(settingsLock);

    Serial.printf("Wi-Fi: connecting to %s...\n", ssid);
    WiFi.disconnect();
    WiFi.begin(ssid, pass[0] ? pass : NULL);
    lastWifiAttempt = millis();
    if (lastWifiAttempt == 0) lastWifiAttempt = 1;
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
  int skipped = 0;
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
    if (!csvRowToJson(row, item, sizeof(item))) {
      if (strncmp(row, "timestamp", 9) != 0) skipped++;
      continue;
    }
    json += count ? "," : "";
    json += item;
    count++;
  }
  if (skipped > 0) {
    Serial.printf("Upload: skipped %d unreadable rows. Check that the field node's clock is set.\n", skipped);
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

int uploadReports() {
  for (int i = 0; i < REPORT_SLOTS; i++) {
    xSemaphoreTake(feedLock, portMAX_DELAY);
    const FeedReport report = reports[i];
    xSemaphoreGive(feedLock);
    if (report.state != REPORT_WAITING) continue;

    char grams[12] = "null";
    if (report.dispensedG >= 0) snprintf(grams, sizeof(grams), "%d", report.dispensedG);
    char body[240], path[72];
    if (report.kind == 'W') {
      snprintf(path, sizeof(path), "/commands/%s/ack", report.commandId);
      if (report.result == 0) snprintf(body, sizeof(body), "{\"status\":\"executed\",\"dispensedG\":%s}", grams);
      else snprintf(body, sizeof(body), "{\"status\":\"failed\",\"dispensedG\":%s,\"error\":\"%s\"}", grams,
                    feedResultText(report.result));
    } else {
      snprintf(path, sizeof(path), "/events");
      snprintf(body, sizeof(body),
               "{\"events\":[{\"ts\":%lu,\"type\":\"feed\",\"source\":\"%s\",\"portionG\":%d,\"dispensedG\":%s}]}",
               (unsigned long)report.ts, report.kind == 'S' ? "schedule" : "manual_button", report.portionG, grams);
    }

    String response;
    const int code = apiRequest("POST", path, body, &response);
    const bool refused = code == 400 || code == 404 || code == 409;
    if (code != 200 && !refused) return code;
    if (refused) Serial.printf("Feeding record #%lu refused by the website (%d).\n", (unsigned long)report.id, code);
    else if (jsonCount(response, "rejected") > 0) Serial.println("Feeding record rejected: the field node's clock is ahead.");
    else Serial.printf("Feeding record #%lu sent to the website.\n", (unsigned long)report.id);

    xSemaphoreTake(feedLock, portMAX_DELAY);
    reports[i].state = REPORT_DONE;
    reports[i].doneAt = millis();
    xSemaphoreGive(feedLock);
  }
  return 0;
}

int fetchCommand() {
  xSemaphoreTake(feedLock, portMAX_DELAY);
  const bool busy = command.active;
  xSemaphoreGive(feedLock);
  if (busy || !fieldLinkUp || time(nullptr) < 1700000000) return 0;

  String response;
  const int code = apiRequest("GET", "/commands/next", "", &response);
  if (code != 200) return code;

  FeedCommand next = {};
  const int idAt = response.indexOf("\"commandId\":\"");
  if (idAt >= 0) strlcpy(next.id, response.c_str() + idAt + 13, sizeof(next.id));
  next.portionG = (int)jsonCount(response, "portionG");
  next.expiresAt = (uint32_t)jsonCount(response, "expiresAt");
  if (strlen(next.id) != COMMAND_ID_LEN || next.portionG <= 0 || next.expiresAt == 0) {
    Serial.println("Feed Now: could not read the website's command.");
    return code;
  }
  next.active = true;
  xSemaphoreTake(feedLock, portMAX_DELAY);
  command = next;
  lastCommandSend = millis() - COMMAND_RESEND_INTERVAL;
  xSemaphoreGive(feedLock);
  Serial.printf("Feed Now: %d g requested on the website. Sending to the field node.\n", next.portionG);
  return code;
}

bool isRetryCode(int code) {
  return code != 0 && code != 200 && code != 204 && code != 400 && code != 404 && code != 413;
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
    Serial.println("Website: 401, the device key is wrong or was rotated. Enter the new one with AT+KEY=");
  } else {
    webStatus = WEB_ERROR;
    if (code == 403) Serial.println("Website: 403, the address must be the Netlify address, not the Render one.");
    else if (code < 0) Serial.printf("Website: connection failed (%s)\n", HTTPClient::errorToString(code).c_str());
    else Serial.printf("Website: HTTP %d, will retry\n", code);
  }
}

void uploadTask(void* param) {
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  tls.setCACert(ROOT_CA);
  unsigned long backoffMs = 0;
  unsigned long lastPoll = 0;
  unsigned long lastReadings = 0;
  bool moreLeft = true;

  for (;;) {
    xSemaphoreTake(settingsLock, portMAX_DELAY);
    bool hasWifi = wifiSsid[0] != '\0';
    bool hasKey = deviceKey[0] != '\0';
    xSemaphoreGive(settingsLock);

    if (!hasWifi) {
      webStatus = WEB_NOT_SET;
      ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
      continue;
    }
    if (!ensureWifi()) {
      webStatus = WEB_NO_WIFI;
      ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
      continue;
    }
    if (!hasKey) {
      webStatus = WEB_NOT_SET;
      ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
      continue;
    }

    if (!bootEventSent) {
      int bootCode = sendBootEvent();
      if (bootCode != 0) setWebStatusFromCode(bootCode);
    }

    int code = uploadReports();

    if (!isRetryCode(code) && millis() - lastPoll >= COMMAND_POLL_INTERVAL) {
      lastPoll = millis();
      const int commandCode = fetchCommand();
      if (commandCode != 0) code = commandCode;
    }
    if (!isRetryCode(code) && (moreLeft || millis() - lastReadings >= READINGS_INTERVAL)) {
      lastReadings = millis();
      const int readingsCode = uploadReadings(&moreLeft);
      if (readingsCode != 0) code = readingsCode;
    }
    if (code == 0 && millis() - lastContact >= HEARTBEAT_INTERVAL) {
      code = apiRequest("GET", "/ping", "", nullptr);
    }
    if (code != 0) setWebStatusFromCode(code);

    unsigned long waitMs = 1000;
    if (code == 401) {
      waitMs = 60000;
    } else if (isRetryCode(code)) {
      moreLeft = true;
      backoffMs = backoffMs == 0 ? 10000 : min(backoffMs * 2, 60000UL);
      waitMs = backoffMs;
    } else {
      backoffMs = 0;
    }
    ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(waitMs));
  }
}
