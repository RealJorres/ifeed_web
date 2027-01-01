#include <SPI.h>
#include <LoRa.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <RTClib.h>
#include <ESP32Servo.h>
#include <HX711.h>
#include <Preferences.h>
#include <math.h>
#include <esp_task_wdt.h>

#define FIRMWARE_VERSION "field-1.0.0"

#define LORA_SS        5
#define LORA_RST       14
#define LORA_DIO0      2
#define LORA_SCK       18
#define LORA_MISO      19
#define LORA_MOSI      23
#define LORA_FREQ      433E6
#define LORA_SYNC_WORD 0xF3
#define LORA_TX_POWER  10
bool loraReady = false;
unsigned long lastLoraInit = 0;
const unsigned long LORA_REFRESH_INTERVAL = 1800000UL;
uint32_t loraRestarts = 0;

#define ONE_WIRE_BUS 4
OneWire oneWire(ONE_WIRE_BUS);
DallasTemperature temp_sensor(&oneWire);

#define TURB_PIN 34
const float TURB_DIVIDER = 1.5;
const float TURB_CLEAR_V = 4.20;
const int   TURB_SAMPLES = 20;

#define PH_PIN 35
const float PH_DIVIDER = 1.5;
const int   PH_SAMPLES = 40;
const float PH_CAL1_PH = 6.86;
const float PH_CAL1_V  = 2.525;
const float PH_CAL2_PH = 4.00;
const float PH_CAL2_V  = 3.040;

LiquidCrystal_I2C lcd(0x27, 20, 4);
#define BTN_UP     32
#define BTN_DOWN   33
#define BTN_SELECT 25
#define BTN_FEED   26

RTC_DS3231 rtc;

#define SERVO_PIN  27
#define MOTOR_RPWM 16
#define MOTOR_LPWM 17
#define HX_DT      39
#define HX_SCK     13

const int      SERVO_MIN_US   = 500;
const int      SERVO_MAX_US   = 2400;
const uint32_t SERVO_MOVE_MS  = 450;
const double   MOTOR_PWM_HZ   = 20000;
const uint8_t  MOTOR_PWM_BITS = 10;
const float    MAX_SPEED_PCT  = 50.0;
const float    RAMP_PCT_PER_S = 40.0;
const float    MAX_OPEN_S     = 90.0;
const uint32_t SPINUP_MS      = 2000;
const uint32_t SPINDOWN_MS    = 5000;
const int      MAX_TRIALS     = 30;
const int      NUM_SLOTS      = 4;

struct FeederSettings {
  int   closeDeg = 0;
  int   openDeg  = 35;
  float speedPct = 25.0;
  float rateGps  = 0.0;
  float scaleCal = 0.0;
  int   bursts   = 4;
  float pauseS   = 5.0;
  int   manualG  = 2000;
};
FeederSettings cfg;

struct FeedSlot { uint8_t on; uint8_t hour; uint8_t minute; uint16_t grams; };
FeedSlot slots[NUM_SLOTS];
uint32_t slotLastDay[NUM_SLOTS] = {0};

enum FeedPhase : uint8_t { PH_IDLE, PH_SPINUP, PH_OPEN, PH_PAUSE, PH_SPINDOWN };
enum JobKind   : uint8_t { JOB_FEED, JOB_RATE, JOB_TRIAL };
enum FeedSource : uint8_t { SRC_SCHEDULE, SRC_BUTTON, SRC_WEB };
enum FeedResult : uint8_t {
  RES_OK, RES_NOT_CALIBRATED, RES_TOO_LONG, RES_BUSY, RES_CALIBRATING,
  RES_LATE, RES_CLOCK, RES_BAD_AMOUNT, RES_STOPPED, RES_STORAGE
};
enum Pending   : uint8_t { PEND_NONE, PEND_RATE, PEND_TRIAL };

FeedPhase feedPhase  = PH_IDLE;
JobKind   jobKind    = JOB_FEED;
bool      jobSpinner = true;
float     jobGrams   = 0;
float     jobOpenS   = 0;
uint32_t  jobBurstMs = 0;
uint32_t  jobPauseMs = 0;
int       jobBursts  = 1;
int       jobBurstNo = 0;
uint32_t  phaseStart = 0;
uint32_t  jobOpenedMs = 0;
FeedSource jobSource = SRC_BUTTON;

const int COMMAND_ID_LEN = 36;
const int MAX_REPORTS    = 12;
const int MAX_SEEN       = 10;
const int MAX_WEB_GRAMS  = 5000;
const int32_t  MAX_COMMAND_AGE_S  = 3600;
const int32_t  RTC_UTC_OFFSET_S   = 8 * 3600;
const uint32_t REPLY_DELAY_MS     = 120;
const uint32_t REPORT_RETRY_MS    = 4300;
const uint32_t REPORT_SLOW_MS     = 30000;
const int      REPORT_FAST_TRIES  = 10;
const uint32_t LOOP_TIMEOUT_MS    = 5000;

struct FeedReport {
  uint32_t id;
  char     kind;
  char     ts[20];
  uint16_t portionG;
  int16_t  dispensedG;
  char     commandId[COMMAND_ID_LEN + 1];
  uint8_t  result;
};
struct FeedLog {
  uint32_t   nextId;
  uint8_t    count;
  FeedReport reports[MAX_REPORTS];
};
FeedLog  feedLog;
uint32_t reportNextSend[MAX_REPORTS] = {0};
uint8_t  reportTries[MAX_REPORTS] = {0};

struct SeenCommands {
  uint8_t next;
  char    ids[MAX_SEEN][COMMAND_ID_LEN + 1];
};
SeenCommands seen;
char jobCommandId[COMMAND_ID_LEN + 1] = "";

char     pendingReply[64] = "";
uint32_t replyDueAt = 0;
uint32_t radioBusyUntil = 0;

Pending pending      = PEND_NONE;
float   pendingValue = 0;
float   trials[MAX_TRIALS];
int     nTrials     = 0;
float   trialTarget = 0;

Preferences prefs;
Servo       gate;
HX711       scale;
ESP32PWM    pwmR, pwmL;

float    motorPct    = 0;
float    motorTarget = 0;
uint32_t lastRampMs  = 0;
uint32_t gateMovedAt = 0;
bool     gateIsOpen  = false;
bool     scaleTared  = false;

uint32_t lastScheduleCheck = 0;
uint32_t lastFeedLcd       = 0;
uint32_t statusHoldUntil   = 0;

unsigned long lastButtonPressTime = 0;
const unsigned long cooldownDelay = 250;
bool prevUp = false, prevDown = false, prevSelect = false, prevFeed = false;

unsigned long lastTempUpdateTime = 0;
const unsigned long tempUpdateInterval = 2000;

unsigned long lastTurbUpdateTime = 0;
const unsigned long turbUpdateInterval = 2000;

unsigned long lastPhUpdateTime = 0;
const unsigned long phUpdateInterval = 2000;

unsigned long lastSendTime = 0;
const unsigned long sendInterval = 10000;
uint32_t packetCount = 0;

float lastTempC   = NAN;
float lastTurbV   = NAN;
float lastTurbNTU = NAN;
float lastPhV     = NAN;
float lastPH      = NAN;

void setup() {
  initFeederOutputs();

  Wire.begin(21, 22);
  Serial.begin(115200);
  Serial.setTimeout(100);
  delay(1000);
  Serial.printf("iFEED field node %s\n", FIRMWARE_VERSION);

  temp_sensor.begin();
  temp_sensor.setWaitForConversion(false);

  int deviceCount = temp_sensor.getDeviceCount();
  Serial.println(deviceCount == 0 ? "No temperature sensor found!" : "Temperature sensor found...");

  temp_sensor.requestTemperatures();
  delay(1000);

  SPI.begin(LORA_SCK, LORA_MISO, LORA_MOSI);
  loraReady = initLoRa();

  findLCD();

  pinMode(BTN_UP, INPUT_PULLUP);
  pinMode(BTN_DOWN, INPUT_PULLUP);
  pinMode(BTN_SELECT, INPUT_PULLUP);
  pinMode(BTN_FEED, INPUT_PULLUP);

  lcd.init();
  lcd.backlight();
  lcd.setCursor(0, 0);
  lcd.print("iFEED System");
  lcd.setCursor(0, 1);
  lcd.print("LCD + Buttons OK");
  delay(2000);
  lcd.clear();

  if (!rtc.begin()) {
    Serial.println("Couldn't find RTC. Check wiring.");
    while (1) {
      delay(1000);
    }
  }

  if (rtc.lostPower()) {
    Serial.println("RTC lost power, setting time to compile time.");
    rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
    Serial.println("Set the exact time by typing T2026-12-06 01:20:00 in Serial Monitor.");
  }

  char ts[20];
  makeTimestamp(ts, sizeof(ts));
  Serial.printf("RTC ready. Time is %s\n", ts);

  scale.begin(HX_DT, HX_SCK);
  scale.set_scale(cfg.scaleCal != 0 ? cfg.scaleCal : 1.0f);
  loadFeedLog();
  reportInterruptedFeed();
  skipSlotsDueNow();

  showFeederSettings();
  Serial.println(F("Type help for feeder commands."));

  showStatus();
  startLoopWatchdog();
}

void startLoopWatchdog() {
#if ESP_IDF_VERSION_MAJOR >= 5
  esp_task_wdt_config_t config = {};
  config.timeout_ms = LOOP_TIMEOUT_MS;
  config.trigger_panic = true;
  if (esp_task_wdt_reconfigure(&config) != ESP_OK) esp_task_wdt_init(&config);
#else
  esp_task_wdt_init(LOOP_TIMEOUT_MS / 1000, true);
#endif
  enableLoopWDT();
}

void loop() {
  checkSerialCommands();

  checkButtons();

  updateFeeder();
  checkSchedule();
  restoreStatusAfterHold();

  getTemperature();
  getTurbidity();
  getPH();

  receiveRadio();
  sendReply();
  sendReadings();
  sendReports();
}

void checkButtons() {
  if (millis() - lastButtonPressTime < cooldownDelay) return;

  const bool up     = digitalRead(BTN_UP) == LOW;
  const bool down   = digitalRead(BTN_DOWN) == LOW;
  const bool select = digitalRead(BTN_SELECT) == LOW;
  const bool feed   = digitalRead(BTN_FEED) == LOW;

  if (feed && !prevFeed) {
    lastButtonPressTime = millis();
    if (feederBusy()) {
      Serial.println("FEED pressed: stopping.");
      abortFeed("FEED button");
    } else {
      Serial.println("MANUAL FEED pressed");
      startFeed(cfg.manualG, SRC_BUTTON, "Button");
    }
  }
  else if (up && !prevUp) {
    lastButtonPressTime = millis();
    cfg.manualG = min(5000, cfg.manualG + 500);
    saveFeederSettings();
    showManualAmount();
  }
  else if (down && !prevDown) {
    lastButtonPressTime = millis();
    cfg.manualG = max(500, cfg.manualG - 500);
    saveFeederSettings();
    showManualAmount();
  }
  else if (select && !prevSelect) {
    lastButtonPressTime = millis();
    showNextSchedule();
  }

  prevUp = up;
  prevDown = down;
  prevSelect = select;
  prevFeed = feed;
}

void showManualAmount() {
  char line[21];
  snprintf(line, sizeof(line), "Manual feed: %d g", cfg.manualG);
  Serial.println(line);
  lcdHold(line, 3000);
}

void showNextSchedule() {
  DateTime now = rtc.now();
  const int nowMin = now.hour() * 60 + now.minute();
  int best = -1, bestDelta = 1441;
  for (int i = 0; i < NUM_SLOTS; i++) {
    if (!slots[i].on) continue;
    const int m = slots[i].hour * 60 + slots[i].minute;
    int delta = (m - nowMin + 1440) % 1440;
    if (delta == 0) delta = 1440;
    if (delta < bestDelta) { bestDelta = delta; best = i; }
  }
  char line[21];
  if (best < 0) snprintf(line, sizeof(line), "No feed schedule");
  else snprintf(line, sizeof(line), "Next %02d:%02d %ug",
                slots[best].hour, slots[best].minute, slots[best].grams);
  Serial.println(line);
  lcdHold(line, 3000);
}

void initFeederOutputs() {
  ESP32PWM::allocateTimer(0);
  ESP32PWM::allocateTimer(1);
  ESP32PWM::allocateTimer(2);
  ESP32PWM::allocateTimer(3);
  pwmR.attachPin(MOTOR_RPWM, MOTOR_PWM_HZ, MOTOR_PWM_BITS);
  pwmL.attachPin(MOTOR_LPWM, MOTOR_PWM_HZ, MOTOR_PWM_BITS);
  motorPct = motorTarget = 0;
  writeMotor(0);

  loadFeederSettings();

  gate.setPeriodHertz(50);
  gateClose();
}

void writeMotor(float pct) {
  pct = constrain(pct, 0.0f, MAX_SPEED_PCT);
  pwmL.writeScaled(0.0);
  pwmR.writeScaled(pct / 100.0);
}

void updateMotorRamp() {
  const uint32_t now = millis();
  const float dt = (now - lastRampMs) / 1000.0f;
  lastRampMs = now;
  if (motorPct == motorTarget) return;
  const float step = RAMP_PCT_PER_S * dt;
  if (motorPct < motorTarget) motorPct = min(motorTarget, motorPct + step);
  else                        motorPct = max(motorTarget, motorPct - step);
  writeMotor(motorPct);
}

void gateTo(int deg) {
  if (!gate.attached()) gate.attach(SERVO_PIN, SERVO_MIN_US, SERVO_MAX_US);
  gate.write(constrain(deg, 0, 180));
  gateMovedAt = millis();
}

void gateOpen()  { gateTo(cfg.openDeg);  gateIsOpen = true; }
void gateClose() { gateTo(cfg.closeDeg); gateIsOpen = false; }

void relaxGate() {
  if (!gateIsOpen && gate.attached() && millis() - gateMovedAt >= SERVO_MOVE_MS) gate.detach();
}

bool feederBusy() { return feedPhase != PH_IDLE; }

void enterPhase(FeedPhase p) {
  feedPhase = p;
  phaseStart = millis();
  lastFeedLcd = 0;
}

FeedResult startFeed(float grams, FeedSource source, const char* label) {
  if (feederBusy()) {
    Serial.println(F("Feeder busy. Type stop (or press FEED) to abort."));
    return RES_BUSY;
  }
  if (cfg.rateGps <= 0) {
    Serial.println(F("Feed refused: no flow rate yet. Run 'rate 10' first."));
    lcdHold("FEED: NOT CALIBRATED", 4000);
    return RES_NOT_CALIBRATED;
  }
  if (grams <= 0) return RES_BAD_AMOUNT;

  const float openS = grams / cfg.rateGps;
  if (openS > MAX_OPEN_S) {
    Serial.printf("Feed refused: needs %.1f s open, over the %.0f s limit.\n", openS, MAX_OPEN_S);
    lcdHold("FEED: TOO LONG", 4000);
    return RES_TOO_LONG;
  }
  if (source != SRC_BUTTON && (pending != PEND_NONE || gateIsOpen || motorTarget > 0)) {
    Serial.println(F("Feed refused: the feeder is being tested or calibrated."));
    return RES_CALIBRATING;
  }
  if (pending != PEND_NONE) {
    pending = PEND_NONE;
    Serial.println(F("Unfinished calibration cancelled."));
  }

  jobKind     = JOB_FEED;
  jobSource   = source;
  jobSpinner  = true;
  jobGrams    = grams;
  jobOpenS    = openS;
  jobBursts   = max(1, cfg.bursts);
  jobBurstNo  = 0;
  jobBurstMs  = (uint32_t)(openS * 1000.0f / jobBursts);
  jobPauseMs  = (uint32_t)(cfg.pauseS * 1000.0f);
  jobOpenedMs = 0;
  if (source != SRC_WEB) jobCommandId[0] = '\0';
  saveActiveFeed(source == SRC_SCHEDULE ? 'S' : source == SRC_BUTTON ? 'B' : 'W');
  if (gateIsOpen) gateClose();
  motorTarget = cfg.speedPct;
  enterPhase(PH_SPINUP);

  char ts[20];
  makeTimestamp(ts, sizeof(ts));
  Serial.printf("[%s] %s feed: %.0f g, gate open %.1f s in %d bursts.\n",
                ts, label, grams, openS, jobBursts);
  return RES_OK;
}

void startRate(float seconds) {
  if (feederBusy()) { Serial.println(F("Feeder busy.")); return; }
  if (!scaleTared || cfg.scaleCal == 0) {
    Serial.println(F("Set up the scale first: tare with the empty container, then cal <grams> if not done before."));
    return;
  }
  if (seconds < 3 || seconds > 60) { Serial.println(F("Use 3 to 60 s, e.g. rate 10")); return; }

  jobKind    = JOB_RATE;
  jobSpinner = false;
  jobBursts  = 1;
  jobBurstNo = 0;
  jobBurstMs = (uint32_t)(seconds * 1000.0f);
  jobPauseMs = 0;
  jobOpenS   = seconds;
  jobGrams   = 0;
  pendingValue = seconds;
  motorTarget  = 0;
  Serial.printf("Spinner OFF. Gate open for %.1f s into your container...\n", seconds);
  gateOpen();
  enterPhase(PH_OPEN);
}

void startTrial(float grams) {
  if (feederBusy()) { Serial.println(F("Feeder busy.")); return; }
  if (cfg.rateGps <= 0) { Serial.println(F("No flow rate yet. Run 'rate 10' first.")); return; }
  if (!scaleTared) { Serial.println(F("Put the empty container on the scale and type tare first.")); return; }
  if (grams <= 0) { Serial.println(F("Give grams, e.g. trial 500")); return; }
  if (nTrials > 0 && fabsf(grams - trialTarget) > 0.5f) {
    Serial.println(F("Different target from earlier trials. Type 'clear' first."));
    return;
  }
  const float openS = grams / cfg.rateGps;
  if (openS > MAX_OPEN_S) { Serial.println(F("Too long. Open wider or use a smaller target.")); return; }

  jobKind    = JOB_TRIAL;
  jobSpinner = false;
  jobBursts  = max(1, cfg.bursts);
  jobBurstNo = 0;
  jobBurstMs = (uint32_t)(openS * 1000.0f / jobBursts);
  jobPauseMs = 1000;
  jobOpenS   = openS;
  jobGrams   = grams;
  trialTarget = grams;
  motorTarget = 0;
  Serial.printf("Trial %d: %.0f g -> gate open %.1f s (spinner OFF).\n", nTrials + 1, grams, openS);
  gateOpen();
  enterPhase(PH_OPEN);
}

void updateFeeder() {
  updateMotorRamp();
  relaxGate();
  if (feedPhase == PH_IDLE) return;

  const uint32_t inPhase = millis() - phaseStart;
  switch (feedPhase) {
    case PH_SPINUP:
      if (inPhase >= SPINUP_MS) { gateOpen(); enterPhase(PH_OPEN); }
      break;
    case PH_OPEN:
      if (inPhase >= jobBurstMs) {
        gateClose();
        jobOpenedMs += inPhase;
        jobBurstNo++;
        if (jobBurstNo < jobBursts) enterPhase(PH_PAUSE);
        else if (jobSpinner)        enterPhase(PH_SPINDOWN);
        else                        finishJob();
      }
      break;
    case PH_PAUSE:
      if (inPhase >= jobPauseMs) { gateOpen(); enterPhase(PH_OPEN); }
      break;
    case PH_SPINDOWN:
      if (inPhase >= SPINDOWN_MS) { motorTarget = 0; finishJob(); }
      break;
    default:
      break;
  }

  if (feederBusy() && millis() - lastFeedLcd >= 500) {
    lastFeedLcd = millis();
    showFeedStatus();
  }
}

void finishJob() {
  feedPhase = PH_IDLE;
  char ts[20];
  makeTimestamp(ts, sizeof(ts));

  if (jobKind == JOB_FEED) {
    reportFeed(jobSource, jobGrams, (int)lroundf(jobGrams), RES_OK);
    Serial.printf("[%s] Feed done: about %.0f g (gate open %.1f s).\n", ts, jobGrams, jobOpenS);
    DateTime now = rtc.now();
    char line[21];
    snprintf(line, sizeof(line), "Fed %.0fg at %02d:%02d", jobGrams, now.hour(), now.minute());
    lcdHold(line, 5000);
  } else if (jobKind == JOB_RATE) {
    pending = PEND_RATE;
    Serial.println(F("Put the container with the feed on the scale, then type: done"));
    lcdHold("CAL: weigh + done", 8000);
  } else {
    pending = PEND_TRIAL;
    Serial.println(F("Weigh the feed (container tared), then type: done"));
    lcdHold("TRIAL: weigh + done", 8000);
  }
}

void abortFeed(const char* why) {
  const bool wasBusy = feederBusy();
  if (feedPhase == PH_OPEN) jobOpenedMs += millis() - phaseStart;
  motorTarget = 0;
  motorPct = 0;
  writeMotor(0);
  gateClose();
  feedPhase = PH_IDLE;
  if (wasBusy) {
    Serial.printf("Feeding STOPPED (%s).\n", why);
    lcdHold("FEED STOPPED", 4000);
    if (jobKind == JOB_FEED) {
      const float fed = min(jobGrams, jobOpenedMs / 1000.0f * cfg.rateGps);
      reportFeed(jobSource, jobGrams, (int)lroundf(fed), RES_STOPPED);
    }
  }
}

void checkSchedule() {
  if (millis() - lastScheduleCheck < 1000) return;
  lastScheduleCheck = millis();

  DateTime now = rtc.now();
  const uint32_t day = now.unixtime() / 86400UL;
  for (int i = 0; i < NUM_SLOTS; i++) {
    if (!slots[i].on) continue;
    if (now.hour() != slots[i].hour || now.minute() != slots[i].minute) continue;
    if (slotLastDay[i] == day) continue;
    slotLastDay[i] = day;
    char src[12];
    snprintf(src, sizeof(src), "Schedule %d", i + 1);
    const FeedResult result = startFeed(slots[i].grams, SRC_SCHEDULE, src);
    if (result != RES_OK) {
      Serial.printf("Schedule %d skipped.\n", i + 1);
      addReport('S', slots[i].grams, 0, "", result);
    }
  }
}

void skipSlotsDueNow() {
  DateTime now = rtc.now();
  const uint32_t day = now.unixtime() / 86400UL;
  for (int i = 0; i < NUM_SLOTS; i++) {
    if (slots[i].on && now.hour() == slots[i].hour && now.minute() == slots[i].minute) {
      slotLastDay[i] = day;
    }
  }
}

bool scaleReady() {
  if (scale.wait_ready_timeout(1000)) return true;
  Serial.println(F("HX711 not responding: DT=VN(39), SCK=D13, VCC=3V3, GND."));
  return false;
}

void handleDone() {
  if (pending == PEND_NONE) { Serial.println(F("Nothing to finish.")); return; }
  if (!scaleReady()) return;
  const float g = scale.get_units(15);

  if (pending == PEND_RATE) {
    if (g < 20.0f) {
      Serial.println(F("Under 20 g. Check the gate opens and the hopper has feed."));
    } else {
      cfg.rateGps = g / pendingValue;
      saveFeederSettings();
      Serial.printf("Collected %.0f g in %.1f s -> %.1f g/s saved.\n", g, pendingValue, cfg.rateGps);
      Serial.printf("2 kg = %.1f s open. Aim for 15-25 s (change openat if not).\n",
                    2000.0f / cfg.rateGps);
    }
  } else {
    if (nTrials < MAX_TRIALS) trials[nTrials++] = g;
    Serial.printf("Trial %d: %.0f g (target %.0f g, %+.1f%%)\n",
                  nTrials, g, trialTarget, (g - trialTarget) / trialTarget * 100.0f);
  }
  pending = PEND_NONE;
  showStatus();
}

void printStats() {
  if (nTrials < 2) { Serial.println(F("Need at least 2 trials.")); return; }
  float sum = 0, mn = trials[0], mx = trials[0];
  for (int i = 0; i < nTrials; i++) {
    sum += trials[i];
    mn = min(mn, trials[i]);
    mx = max(mx, trials[i]);
  }
  const float mean = sum / nTrials;
  float var = 0;
  for (int i = 0; i < nTrials; i++) var += (trials[i] - mean) * (trials[i] - mean);
  const float sd = sqrtf(var / (nTrials - 1));
  const float errPct = (mean - trialTarget) / trialTarget * 100.0f;

  Serial.printf("Trials: %d   Target: %.0f g\n", nTrials, trialTarget);
  Serial.printf("Mean %.1f g   SD %.1f g   CV %.1f%%\n", mean, sd, sd / mean * 100.0f);
  Serial.printf("Min %.0f g   Max %.0f g\n", mn, mx);
  Serial.printf("Mean error %+.1f%%   Accuracy %.1f%%\n", errPct, 100.0f - fabsf(errPct));
}

void fixRate() {
  if (nTrials < 3) { Serial.println(F("Run at least 3 trials first.")); return; }
  float sum = 0;
  for (int i = 0; i < nTrials; i++) sum += trials[i];
  const float mean = sum / nTrials;
  cfg.rateGps *= mean / trialTarget;
  saveFeederSettings();
  Serial.printf("Rate corrected to %.1f g/s. Type 'clear' and test again.\n", cfg.rateGps);
}

void loadFeederSettings() {
  prefs.begin("feeder", true);
  cfg.closeDeg = prefs.getInt("close", cfg.closeDeg);
  cfg.openDeg  = prefs.getInt("open", cfg.openDeg);
  cfg.speedPct = prefs.getFloat("speed", cfg.speedPct);
  cfg.rateGps  = prefs.getFloat("rate", cfg.rateGps);
  cfg.scaleCal = prefs.getFloat("scal", cfg.scaleCal);
  cfg.bursts   = prefs.getInt("bursts", cfg.bursts);
  cfg.pauseS   = prefs.getFloat("pause", cfg.pauseS);
  cfg.manualG  = prefs.getInt("manual", cfg.manualG);
  if (prefs.getBytesLength("slots") == sizeof(slots)) prefs.getBytes("slots", slots, sizeof(slots));
  else memset(slots, 0, sizeof(slots));
  prefs.end();
}

void saveFeederSettings() {
  prefs.begin("feeder", false);
  prefs.putInt("close", cfg.closeDeg);
  prefs.putInt("open", cfg.openDeg);
  prefs.putFloat("speed", cfg.speedPct);
  prefs.putFloat("rate", cfg.rateGps);
  prefs.putFloat("scal", cfg.scaleCal);
  prefs.putInt("bursts", cfg.bursts);
  prefs.putFloat("pause", cfg.pauseS);
  prefs.putInt("manual", cfg.manualG);
  prefs.putBytes("slots", slots, sizeof(slots));
  prefs.end();
}

void showFeederSettings() {
  Serial.println(F("---- Feeder ----"));
  Serial.printf("Gate: closed %d deg, open %d deg\n", cfg.closeDeg, cfg.openDeg);
  if (cfg.rateGps > 0) Serial.printf("Flow rate: %.1f g/s (2 kg = %.1f s open)\n", cfg.rateGps, 2000.0f / cfg.rateGps);
  else                 Serial.println(F("Flow rate: NOT SET (run rate 10) - feeding is blocked"));
  Serial.printf("Spinner: %.0f%% (cap %.0f%%)   Bursts: %d, pause %.1f s\n",
                cfg.speedPct, MAX_SPEED_PCT, cfg.bursts, cfg.pauseS);
  Serial.printf("FEED button amount: %d g   Scale: %s\n", cfg.manualG,
                cfg.scaleCal != 0 ? "calibrated" : "not calibrated");
  for (int i = 0; i < NUM_SLOTS; i++) {
    if (slots[i].on) Serial.printf("Schedule %d: %02d:%02d  %u g\n", i + 1, slots[i].hour, slots[i].minute, slots[i].grams);
    else             Serial.printf("Schedule %d: off\n", i + 1);
  }
}

void printFeederHelp() {
  Serial.println(F(
    "---- Commands (Newline) ----\n"
    "T2026-12-06 01:20:00     set the clock\n"
    "show                     feeder settings + schedule\n"
    "feed <g>                 feed now (spinner + gate)\n"
    "stop  (or x)             stop everything\n"
    "sched <1-4> <HH:MM> <g>  set a daily feeding, e.g. sched 1 07:00 2000\n"
    "sched <1-4> off          turn a feeding off\n"
    "manual <g>               amount for the FEED button\n"
    "o / c                    open / close gate (test)\n"
    "openat <deg>             open angle (re-measure rate after)\n"
    "closeat <deg>            closed angle\n"
    "spin <pct>               spinner test, spin 0 = off\n"
    "speed <pct>              spinner speed when feeding\n"
    "bursts <n> / pause <s>   split a feed into n openings\n"
    "tare / cal <g> / w       scale: zero / calibrate / read\n"
    "rate <s>  then done      measure flow rate (spinner off)\n"
    "trial <g> then done      accuracy test (spinner off)\n"
    "stats / fixrate / clear  accuracy results"));
}

uint32_t airtimeMs(size_t len) {
  const uint32_t symbols = 8 + (8 * len + 16 + 27) / 28 * 5;
  return (symbols * 1024 + 12544) / 1000 + 1;
}

bool radioFree() { return (int32_t)(millis() - radioBusyUntil) >= 0; }

bool transmit(const char* packet) {
  if (!LoRa.beginPacket()) {
    loraRestarts++;
    Serial.printf("LoRa stuck (still busy). Restarting the radio (restart #%lu).\n",
                  (unsigned long)loraRestarts);
    loraReady = initLoRa();
    showStatus();
    if (!loraReady || !LoRa.beginPacket()) {
      Serial.println("Packet skipped.");
      return false;
    }
  }
  LoRa.print(packet);
  LoRa.endPacket(true);
  radioBusyUntil = millis() + airtimeMs(strlen(packet)) + 20;
  return true;
}

void receiveRadio() {
  if (!loraReady || !radioFree()) return;
  if (!LoRa.parsePacket()) return;

  char buf[96];
  size_t len = 0;
  while (LoRa.available()) {
    const char c = (char)LoRa.read();
    if (len < sizeof(buf)) buf[len++] = c;
  }
  if (len >= sizeof(buf)) return;
  buf[len] = '\0';

  char id[COMMAND_ID_LEN + 1];
  int grams, used = 0;
  unsigned long number;
  if (sscanf(buf, "IFC,%36[0-9a-fA-F-],%d,%lu%n", id, &grams, &number, &used) == 3 &&
      used == (int)len && strlen(id) == COMMAND_ID_LEN) {
    handleWebCommand(id, grams, (uint32_t)number);
  } else if (sscanf(buf, "IFA,%lu%n", &number, &used) == 1 && used == (int)len) {
    removeReport((uint32_t)number);
  }
}

void sendReply() {
  if (pendingReply[0] == '\0' || !loraReady || !radioFree()) return;
  if ((int32_t)(millis() - replyDueAt) < 0) return;
  transmit(pendingReply);
  pendingReply[0] = '\0';
}

void sendReports() {
  if (!loraReady || !radioFree() || pendingReply[0] != '\0') return;
  for (int i = 0; i < feedLog.count; i++) {
    if ((int32_t)(millis() - reportNextSend[i]) < 0) continue;
    const FeedReport& r = feedLog.reports[i];
    char dispensed[8] = "";
    if (r.dispensedG >= 0) snprintf(dispensed, sizeof(dispensed), "%d", r.dispensedG);
    char packet[112];
    snprintf(packet, sizeof(packet), "IFR,%lu,%c,%s,%u,%s,%s,%u", (unsigned long)r.id, r.kind, r.ts,
             (unsigned)r.portionG, dispensed, r.commandId, (unsigned)r.result);
    if (transmit(packet)) Serial.printf("LoRa sent: %s\n", packet);
    if (reportTries[i] < REPORT_FAST_TRIES) reportTries[i]++;
    reportNextSend[i] = millis() + (reportTries[i] < REPORT_FAST_TRIES ? REPORT_RETRY_MS : REPORT_SLOW_MS);
    return;
  }
}

void handleWebCommand(const char* id, int grams, uint32_t expiresAt) {
  snprintf(pendingReply, sizeof(pendingReply), "IFK,%s", id);
  replyDueAt = millis() + REPLY_DELAY_MS;
  if (commandSeen(id)) return;

  Serial.printf("Website feed command: %d g\n", grams);
  const int32_t left = (int32_t)(expiresAt - (rtc.now().unixtime() - RTC_UTC_OFFSET_S));
  FeedResult result = RES_OK;
  if (!rememberCommand(id))                     result = RES_STORAGE;
  else if (left <= 0)                           result = RES_LATE;
  else if (left > MAX_COMMAND_AGE_S)            result = RES_CLOCK;
  else if (grams < 1 || grams > MAX_WEB_GRAMS)  result = RES_BAD_AMOUNT;
  else if (feederBusy())                        result = RES_BUSY;
  else {
    strlcpy(jobCommandId, id, sizeof(jobCommandId));
    result = startFeed(grams, SRC_WEB, "Website");
  }
  if (result != RES_OK) {
    Serial.printf("Website feed refused (reason %d).\n", (int)result);
    addReport('W', constrain(grams, 0, MAX_WEB_GRAMS), 0, id, result);
  }
}

bool commandSeen(const char* id) {
  for (int i = 0; i < MAX_SEEN; i++) {
    if (strcmp(seen.ids[i], id) == 0) return true;
  }
  return false;
}

bool rememberCommand(const char* id) {
  strlcpy(seen.ids[seen.next], id, sizeof(seen.ids[0]));
  seen.next = (seen.next + 1) % MAX_SEEN;
  prefs.begin("feedlog", false);
  const bool saved = prefs.putBytes("seen", &seen, sizeof(seen)) == sizeof(seen);
  prefs.end();
  return saved;
}

void loadFeedLog() {
  prefs.begin("feedlog", false);
  if (prefs.getBytesLength("log") != sizeof(feedLog) ||
      prefs.getBytes("log", &feedLog, sizeof(feedLog)) != sizeof(feedLog) || feedLog.count > MAX_REPORTS) {
    memset(&feedLog, 0, sizeof(feedLog));
    feedLog.nextId = 1;
  }
  if (prefs.getBytesLength("seen") != sizeof(seen) ||
      prefs.getBytes("seen", &seen, sizeof(seen)) != sizeof(seen) || seen.next >= MAX_SEEN) {
    memset(&seen, 0, sizeof(seen));
  }
  prefs.end();
}

void saveFeedLog() {
  prefs.begin("feedlog", false);
  if (prefs.putBytes("log", &feedLog, sizeof(feedLog)) != sizeof(feedLog)) {
    Serial.println(F("Could not save the feeding record. It is lost if the power goes out."));
  }
  prefs.end();
}

void addReport(char kind, int portionG, int dispensedG, const char* commandId, uint8_t result) {
  char ts[20];
  makeTimestamp(ts, sizeof(ts));
  addReportAt(kind, ts, portionG, dispensedG, commandId, result);
}

void addReportAt(char kind, const char* ts, int portionG, int dispensedG, const char* commandId, uint8_t result) {
  if (feedLog.count == MAX_REPORTS) dropReport(0);
  const int i = feedLog.count++;
  FeedReport& r = feedLog.reports[i];
  memset(&r, 0, sizeof(r));
  r.id = feedLog.nextId++;
  r.kind = kind;
  strlcpy(r.ts, ts, sizeof(r.ts));
  r.portionG = (uint16_t)portionG;
  r.dispensedG = (int16_t)dispensedG;
  strlcpy(r.commandId, commandId, sizeof(r.commandId));
  r.result = result;
  reportNextSend[i] = millis() + 500;
  reportTries[i] = 0;
  saveFeedLog();
}

void dropReport(int index) {
  for (int i = index; i + 1 < feedLog.count; i++) {
    feedLog.reports[i] = feedLog.reports[i + 1];
    reportNextSend[i] = reportNextSend[i + 1];
    reportTries[i] = reportTries[i + 1];
  }
  feedLog.count--;
}

void removeReport(uint32_t id) {
  for (int i = 0; i < feedLog.count; i++) {
    if (feedLog.reports[i].id != id) continue;
    dropReport(i);
    saveFeedLog();
    Serial.printf("Website has feeding record #%lu.\n", (unsigned long)id);
    return;
  }
}

void reportFeed(FeedSource source, float portionG, int dispensedG, FeedResult result) {
  const char kind = source == SRC_SCHEDULE ? 'S' : source == SRC_BUTTON ? 'B' : 'W';
  addReport(kind, (int)lroundf(portionG), dispensedG, source == SRC_WEB ? jobCommandId : "", result);
  saveActiveFeed('\0');
}

void saveActiveFeed(char kind) {
  prefs.begin("feedlog", false);
  if (kind == '\0') {
    prefs.remove("active");
  } else {
    char ts[20], text[40];
    makeTimestamp(ts, sizeof(ts));
    snprintf(text, sizeof(text), "%c,%d,%s", kind, (int)lroundf(jobGrams), ts);
    prefs.putString("active", text);
  }
  prefs.end();
}

void reportInterruptedFeed() {
  prefs.begin("feedlog", true);
  const String text = prefs.isKey("active") ? prefs.getString("active", "") : String("");
  prefs.end();
  char kind, ts[20];
  int grams;
  if (sscanf(text.c_str(), "%c,%d,%19[0-9: -]", &kind, &grams, ts) != 3) return;
  Serial.println(F("The last feed was cut short by a restart. The amount fed is unknown: check the cage."));
  if (kind != 'W') addReportAt(kind, ts, grams, -1, "", RES_STOPPED);
  saveActiveFeed('\0');
}

void checkSerialCommands() {
  if (!Serial.available()) return;

  String cmd = Serial.readStringUntil('\n');
  cmd.trim();
  if (cmd.length() == 0) return;

  if (cmd[0] == 'T' && cmd.length() > 1 && isDigit(cmd[1])) {
    int y, mo, d, h, mi, s;
    if (sscanf(cmd.c_str() + 1, "%d-%d-%d %d:%d:%d", &y, &mo, &d, &h, &mi, &s) == 6 &&
        y >= 2024 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 &&
        h >= 0 && h < 24 && mi >= 0 && mi < 60 && s >= 0 && s < 60) {
      rtc.adjust(DateTime(y, mo, d, h, mi, s));
      Serial.printf("RTC set to %04d-%02d-%02d %02d:%02d:%02d\n", y, mo, d, h, mi, s);
      skipSlotsDueNow();
    } else {
      Serial.println("Wrong format. Example: T2026-12-06 01:20:00");
    }
    return;
  }

  handleFeederCommand(cmd);
}

void handleFeederCommand(String line) {
  String cmd = line, arg;
  const int sp = line.indexOf(' ');
  if (sp > 0) { cmd = line.substring(0, sp); arg = line.substring(sp + 1); arg.trim(); }
  cmd.toLowerCase();
  const bool  hasArg = arg.length() > 0;
  const float v      = arg.toFloat();

  if (cmd == "stop" || cmd == "x") { abortFeed("stop command"); Serial.println(F("Stopped.")); return; }
  if (cmd == "help") { printFeederHelp(); return; }
  if (cmd == "show") { showFeederSettings(); return; }

  if (feederBusy()) { Serial.println(F("Feeder busy. Type stop to abort.")); return; }

  if (cmd == "feed") {
    startFeed(hasArg ? v : cfg.manualG, SRC_BUTTON, "Serial");
  }
  else if (cmd == "sched") {
    if (!hasArg) { showFeederSettings(); return; }
    int n, h, m, g;
    char word[8];
    if (sscanf(arg.c_str(), "%d %d:%d %d", &n, &h, &m, &g) == 4 &&
        n >= 1 && n <= NUM_SLOTS && h >= 0 && h < 24 && m >= 0 && m < 60 && g >= 100 && g <= 5000) {
      slots[n - 1] = FeedSlot{1, (uint8_t)h, (uint8_t)m, (uint16_t)g};
      saveFeederSettings();
      Serial.printf("Schedule %d: %02d:%02d  %d g\n", n, h, m, g);
    } else if (sscanf(arg.c_str(), "%d %7s", &n, word) == 2 && n >= 1 && n <= NUM_SLOTS &&
               strcmp(word, "off") == 0) {
      slots[n - 1].on = 0;
      saveFeederSettings();
      Serial.printf("Schedule %d off\n", n);
    } else {
      Serial.println(F("Use: sched 1 07:00 2000   or   sched 1 off   (100-5000 g)"));
    }
  }
  else if (cmd == "manual" && hasArg) {
    cfg.manualG = constrain((int)v, 100, 5000);
    saveFeederSettings();
    showManualAmount();
  }
  else if (cmd == "o") { gateOpen(); Serial.println(F("Gate open. Type c to close.")); }
  else if (cmd == "c") { gateClose(); Serial.println(F("Gate closed.")); }
  else if (cmd == "openat" && hasArg) {
    cfg.openDeg = constrain((int)v, 0, 180);
    cfg.rateGps = 0;
    saveFeederSettings();
    gateOpen();
    Serial.printf("Open angle %d deg. Flow rate cleared: run rate 10 again. Type c to close.\n", cfg.openDeg);
  }
  else if (cmd == "closeat" && hasArg) {
    cfg.closeDeg = constrain((int)v, 0, 180);
    saveFeederSettings();
    gateClose();
    Serial.printf("Closed angle %d deg.\n", cfg.closeDeg);
  }
  else if (cmd == "spin" && hasArg) {
    motorTarget = constrain(v, 0.0f, MAX_SPEED_PCT);
    Serial.printf("Spinner -> %.0f%% (spin 0 to stop)\n", motorTarget);
  }
  else if (cmd == "speed" && hasArg)  { cfg.speedPct = constrain(v, 0.0f, MAX_SPEED_PCT); saveFeederSettings(); showFeederSettings(); }
  else if (cmd == "bursts" && hasArg) { cfg.bursts = constrain((int)v, 1, 20); saveFeederSettings(); showFeederSettings(); }
  else if (cmd == "pause" && hasArg)  { cfg.pauseS = constrain(v, 0.0f, 60.0f); saveFeederSettings(); showFeederSettings(); }
  else if (cmd == "tare") {
    if (scaleReady()) { scale.tare(15); scaleTared = true; Serial.println(F("Scale zeroed.")); }
  }
  else if (cmd == "cal" && hasArg) {
    if (!scaleReady()) return;
    if (!scaleTared) { Serial.println(F("Type tare with the scale empty first.")); return; }
    if (v <= 0) { Serial.println(F("Use the known weight in grams, e.g. cal 1000")); return; }
    const double raw = scale.get_value(15);
    const float factor = (float)(raw / v);
    if (fabsf(factor) < 1.0f) { Serial.println(F("No weight detected. Tare empty first, then add the weight.")); return; }
    scale.set_scale(factor);
    cfg.scaleCal = factor;
    saveFeederSettings();
    Serial.printf("Scale factor %.2f saved. Reads %.0f g now.\n", factor, scale.get_units(10));
  }
  else if (cmd == "w") {
    if (scaleReady()) Serial.printf("Weight: %.1f g\n", scale.get_units(10));
  }
  else if (cmd == "rate" && hasArg)  startRate(v);
  else if (cmd == "trial" && hasArg) startTrial(v);
  else if (cmd == "done")    handleDone();
  else if (cmd == "stats")   printStats();
  else if (cmd == "fixrate") fixRate();
  else if (cmd == "clear")   { nTrials = 0; pending = PEND_NONE; Serial.println(F("Trials cleared.")); }
  else Serial.println(F("Unknown command. Type help"));
}

void getTemperature() {
  if (millis() - lastTempUpdateTime < tempUpdateInterval) return;
  lastTempUpdateTime = millis();

  float tempC = temp_sensor.getTempCByIndex(0);

  if (tempC == DEVICE_DISCONNECTED_C) {
    lastTempC = NAN;
    Serial.println("Error: could not read temperature data.");
    lcdLine(0, "Temp: ERROR");
  } else {
    lastTempC = tempC;
    char line[21];
    snprintf(line, sizeof(line), "Temp: %.1f C", tempC);
    lcdLine(0, line);
    Serial.printf("Temperature: %.2f C\n", tempC);
  }

  temp_sensor.requestTemperatures();
}

void getTurbidity() {
  if (millis() - lastTurbUpdateTime < turbUpdateInterval) return;
  lastTurbUpdateTime = millis();

  uint32_t sum = 0;
  for (int i = 0; i < TURB_SAMPLES; i++) {
    sum += analogReadMilliVolts(TURB_PIN);
  }
  float pinV = (sum / (float)TURB_SAMPLES) / 1000.0;
  float sensorV = pinV * TURB_DIVIDER;

  if (sensorV < 0.1) {
    lastTurbV = NAN;
    lastTurbNTU = NAN;
    Serial.println("Error: turbidity sensor reads 0 V. Check wiring.");
    lcdLine(1, "Turbidity: ERROR");
    return;
  }

  float v = sensorV * (4.2 / TURB_CLEAR_V);

  float ntu;
  if (v >= 4.2)      ntu = 0;
  else if (v <= 2.5) ntu = 3000;
  else               ntu = -1120.4 * v * v + 5742.3 * v - 4352.9;

  lastTurbV = sensorV;
  lastTurbNTU = ntu;

  char line[21];
  snprintf(line, sizeof(line), "Turb:%.2fV %5.0fNTU", sensorV, ntu);
  lcdLine(1, line);

  Serial.printf("Turbidity: %.2f V, ~%.0f NTU\n", sensorV, ntu);
}

void getPH() {
  if (millis() - lastPhUpdateTime < phUpdateInterval) return;
  lastPhUpdateTime = millis();

  uint32_t sum = 0;
  for (int i = 0; i < PH_SAMPLES; i++) {
    sum += analogReadMilliVolts(PH_PIN);
  }
  float poV = (sum / (float)PH_SAMPLES) / 1000.0 * PH_DIVIDER;

  if (poV < 0.1) {
    lastPhV = NAN;
    lastPH = NAN;
    Serial.println("Error: pH board reads 0 V. Check wiring.");
    lcdLine(2, "pH: ERROR");
    return;
  }

  float ph = PH_CAL1_PH +
             (poV - PH_CAL1_V) * (PH_CAL2_PH - PH_CAL1_PH) / (PH_CAL2_V - PH_CAL1_V);

  lastPhV = poV;

  if (ph < 0 || ph > 14) {
    lastPH = NAN;
    Serial.printf("pH out of range (%.2f, Po %.3f V). Check probe and calibration.\n", ph, poV);
    lcdLine(2, "pH: CHECK PROBE");
    return;
  }

  lastPH = ph;

  char line[21];
  snprintf(line, sizeof(line), "pH: %.2f  Po:%.2fV", ph, poV);
  lcdLine(2, line);

  Serial.printf("pH: %.2f (Po %.3f V)\n", ph, poV);
}

bool initLoRa() {
  Serial.println("Initializing LoRa...");

  LoRa.setPins(LORA_SS, LORA_RST, LORA_DIO0);

  if (!LoRa.begin(LORA_FREQ)) {
    uint8_t version = readLoRaVersion();
    Serial.printf("LoRa init FAILED. Module answered 0x%02X (a working module answers 0x12).\n", version);
    if (version == 0xFF)      Serial.println("0xFF: no answer. Check 3.3V power, MISO (D19) and NSS (D5).");
    else if (version == 0x00) Serial.println("0x00: module silent. Check 3.3V power and GND.");
    else                      Serial.println("Wrong value: garbled. Check for solder bridges and loose SCK/MOSI/MISO.");
    return false;
  }

  LoRa.setSyncWord(LORA_SYNC_WORD);
  LoRa.enableCrc();
  LoRa.setTxPower(LORA_TX_POWER);

  lastLoraInit = millis();
  Serial.println("LoRa init OK — module detected and responding.");
  return true;
}

uint8_t readLoRaVersion() {
  pinMode(LORA_SS, OUTPUT);
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  digitalWrite(LORA_SS, LOW);
  SPI.transfer(0x42);
  uint8_t value = SPI.transfer(0x00);
  digitalWrite(LORA_SS, HIGH);
  SPI.endTransaction();
  return value;
}

void makeTimestamp(char* buf, size_t len) {
  DateTime now = rtc.now();
  snprintf(buf, len, "%04d-%02d-%02d %02d:%02d:%02d",
           now.year(), now.month(), now.day(),
           now.hour(), now.minute(), now.second());
}

void sendReadings() {
  if (millis() - lastSendTime < sendInterval || !radioFree()) return;
  lastSendTime = millis();

  if (!loraReady) {
    loraReady = initLoRa();
    showStatus();
    if (!loraReady) return;
  }

  if (millis() - lastLoraInit >= LORA_REFRESH_INTERVAL) {
    Serial.println("Refreshing LoRa settings (every 30 min).");
    loraReady = initLoRa();
    showStatus();
    if (!loraReady) return;
  }

  char ts[20];
  makeTimestamp(ts, sizeof(ts));

  char tBuf[12] = "", vBuf[12] = "", nBuf[12] = "", pvBuf[12] = "", phBuf[12] = "";
  if (!isnan(lastTempC))   snprintf(tBuf,  sizeof(tBuf),  "%.2f", lastTempC);
  if (!isnan(lastTurbV))   snprintf(vBuf,  sizeof(vBuf),  "%.3f", lastTurbV);
  if (!isnan(lastTurbNTU)) snprintf(nBuf,  sizeof(nBuf),  "%.0f", lastTurbNTU);
  if (!isnan(lastPhV))     snprintf(pvBuf, sizeof(pvBuf), "%.3f", lastPhV);
  if (!isnan(lastPH))      snprintf(phBuf, sizeof(phBuf), "%.2f", lastPH);

  char packet[128];
  snprintf(packet, sizeof(packet), "IFD,%lu,%s,%s,%s,%s,%s,%s",
           (unsigned long)packetCount, ts, tBuf, vBuf, nBuf, pvBuf, phBuf);

  if (!transmit(packet)) return;

  Serial.printf("LoRa sent: %s\n", packet);
  packetCount++;
  showStatus();
}

void showStatus() {
  if (feederBusy()) { showFeedStatus(); return; }
  if ((int32_t)(statusHoldUntil - millis()) > 0) return;

  char line[21];
  if (loraReady) {
    snprintf(line, sizeof(line), "LoRa:OK Tx:%lu R:%lu",
             (unsigned long)packetCount, (unsigned long)loraRestarts);
  } else {
    snprintf(line, sizeof(line), "LoRa:FAIL R:%lu", (unsigned long)loraRestarts);
  }
  lcdLine(3, line);
}

void showFeedStatus() {
  char line[21];
  const uint32_t inPhase = millis() - phaseStart;
  const char* what = (jobKind == JOB_FEED) ? "FEED" : "CAL";
  switch (feedPhase) {
    case PH_SPINUP:
      snprintf(line, sizeof(line), "%s %.0fg SPIN UP", what, jobGrams);
      break;
    case PH_OPEN: {
      const float left = (jobBurstMs - min(inPhase, jobBurstMs)) / 1000.0f;
      snprintf(line, sizeof(line), "%s OPEN %d/%d %.1fs", what, jobBurstNo + 1, jobBursts, left);
      break;
    }
    case PH_PAUSE:
      snprintf(line, sizeof(line), "%s PAUSE %d/%d", what, jobBurstNo, jobBursts);
      break;
    case PH_SPINDOWN:
      snprintf(line, sizeof(line), "%s SPIN DOWN", what);
      break;
    default:
      return;
  }
  lcdLine(3, line);
}

void lcdHold(const char* text, uint32_t ms) {
  lcdLine(3, text);
  statusHoldUntil = millis() + ms;
  if (statusHoldUntil == 0) statusHoldUntil = 1;
}

void restoreStatusAfterHold() {
  if (statusHoldUntil != 0 && (int32_t)(millis() - statusHoldUntil) >= 0) {
    statusHoldUntil = 0;
    showStatus();
  }
}

void lcdLine(uint8_t row, const char* text) {
  char padded[21];
  snprintf(padded, sizeof(padded), "%-20s", text);
  lcd.setCursor(0, row);
  lcd.print(padded);
}

void findLCD() {
  byte error, address;
  int devicesFound = 0;

  for (address = 1; address < 127; address++) {
    Wire.beginTransmission(address);
    error = Wire.endTransmission();

    if (error == 0) {
      Serial.print("I2C device found at address 0x");
      if (address < 16) Serial.print("0");
      Serial.println(address, HEX);
      devicesFound++;
    }
  }

  if (devicesFound == 0) {
    Serial.println("No I2C devices found. Check wiring.");
  }
  delay(2000);
}
