#include <Wire.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WebServer.h>
#include <Preferences.h>
#include <time.h>
#include <math.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/queue.h>
#include <freertos/portmacro.h>

#include "secrets.h"
#include "emqx_ca.h"

// ============================================
// KNEE-CPM MONITOR — FIRMWARE ESP32 + MQTT TLS
// Basis: pkeloroo.ino + Integrasi EMQX Cloud Serverless
// Hardware: ESP32 DevKit V1 + AS5600 + OLED SSD1306 + 2 Button
// ============================================

// HARDWARE PINS (Jangan diubah kecuali wiring fisik berubah)
#define SDA_PIN       21
#define SCL_PIN       22
#define BUTTON_ONOFF  18
#define BUTTON_CAL    19

// DRV8833 MOTOR DRIVER PINS (Referensi kode Aly)
#define MOTOR_IN1     25
#define MOTOR_IN2     26
#define MOTOR_SLEEP   27

// I2C ADDRESS & TIMEOUT
#define AS5600_ADDR   0x36
#define OLED_ADDR     0x3C
#define I2C_CLOCK_HZ  400000
#define I2C_TIMEOUT_MS 20

// AS5600 REGISTER & STATUS BITS (Datasheet AS5600 Reg 0x0B)
#define STATUS_REG            0x0B
#define RAW_ANGLE_REG         0x0C
#define AS5600_COUNTS_PER_REV 4096
#define MAGNET_DETECTED_MASK  0x20  // Bit 5 (MD): Magnet terdeteksi
#define MAGNET_TOO_WEAK_MASK  0x10  // Bit 4 (ML): AGC max gain overflow (terlalu lemah)
#define MAGNET_TOO_STRONG_MASK 0x08 // Bit 3 (MH): AGC min gain overflow (terlalu kuat)

// NVS / PREFERENCES ZERO REFERENCE
const char *NVS_NAMESPACE      = "knee_cpm";
const char *NVS_KEY_ZERO_VALID = "zero_valid";
const char *NVS_KEY_ZERO_RAW   = "zero_raw";

// OLED CONFIGURATION
#define SCREEN_WIDTH  128
#define SCREEN_HEIGHT 64

Adafruit_SSD1306 display(
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  &Wire,
  -1
);

// ============================================
// PARAMETER SENSOR & BATAS OPERASIONAL (BELUM TERKALIBRASI FISIK)
// ============================================
// Ubah ANGLE_DIRECTION menjadi +1 atau -1 setelah uji engsel fisik
// agar gerakan fleksi lutut (90° -> 180°) menaikkan pembacaan sudut.
#define ANGLE_DIRECTION        1
#define MIN_ANGLE              90.0f
#define MAX_ANGLE              180.0f
#define ANGLE_LIMIT_DEADBAND   1.0f

// Konfigurasi DRV8833 & Kontrol Posisi Closed-Loop (Referensi kode Aly)
#define INCREASE_USES_REVERSE  true
#define MOTOR_TIMEOUT_MS       7000UL
#define MOTOR_TOLERANCE_DEG    1.0f
#define MOTOR_PWM_FREQ_HZ      20000
#define MOTOR_PWM_RES_BITS     8
#define MOTOR_SPEED_MIN_PCT    60
#define MOTOR_SPEED_MAX_PCT    100
#define MOTOR_SPEED_DEFAULT    100
#define CPM_MAX_CYCLES         500
#define CPM_MAX_PAUSE_SEC      30
#define CPM_MAX_DURATION_SEC   3600
#define SOFT_FLEX_MAX_STEP_DEG 90
#define SOFT_FLEX_MAX_PAUSE_SEC 60

// ============================================
// EMQX CLOUD SERVERLESS & MQTT CONFIGURATION
// ============================================
const char *MQTT_BROKER_HOST = "y0a61260.ala.asia-southeast1.emqxsl.com";
const uint16_t MQTT_BROKER_PORT = 8883;

const char *TOPIC_TELEMETRY = "knee-cpm/telemetry";
const char *TOPIC_STATUS    = "knee-cpm/status";
const char *TOPIC_COMMAND   = "knee-cpm/command";
const char *TOPIC_ACK       = "knee-cpm/ack";

// NTP Configuration (WIB / UTC+7 untuk validasi sertifikat TLS)
const long GMT_OFFSET_SEC      = 7L * 3600L;
const int  DAYLIGHT_OFFSET_SEC = 0;
const time_t MIN_VALID_EPOCH   = 1700000000UL;

// Non-blocking Timing & Buffers
const unsigned long SENSOR_INTERVAL_MS         = 100;   // 10 Hz pembacaan AS5600
const unsigned long TELEMETRY_INTERVAL_MS      = 250;   // 4 Hz publish ke broker
const unsigned long OLED_INTERVAL_MS           = 200;   // 5 Hz refresh OLED
const unsigned long STATUS_HYSTERESIS_MS       = 400;   // Redam jitter batas sudut
const unsigned long WIFI_RECONNECT_INTERVAL_MS = 15000; // Jeda cooldown sebelum retry STA
const unsigned long WIFI_CONNECT_TIMEOUT_MS    = 20000; // Timeout satu percobaan koneksi STA/DHCP
const unsigned long NTP_RETRY_INTERVAL_MS      = 15000; // Sinkronisasi NTP non-blocking
const unsigned long MQTT_BACKOFF_MIN_MS        = 3000;  // Backoff awal 3 detik
const unsigned long MQTT_BACKOFF_MAX_MS        = 30000; // Backoff maksimal 30 detik
const uint16_t MQTT_BUFFER_SIZE                = 1024;
const uint16_t MQTT_KEEPALIVE_SEC              = 30;
const uint16_t MQTT_SOCKET_TIMEOUT_SEC         = 2;     // Batas tunggu read/CONNACK socket MQTT
const uint8_t  TLS_HANDSHAKE_TIMEOUT_SEC       = 5;

// Clients, Storage & Server
WebServer server(80);
Preferences preferences;
WiFiClientSecure secureClient;
PubSubClient mqttClient(secureClient);

// ============================================
// SYSTEM VARIABLES
// ============================================
bool oledAvailable    = false;
bool monitoring       = false;
bool magnetDetected   = false;
bool magnetTooWeak    = false;
bool magnetTooStrong  = false;
bool magnetHealthy    = false;
bool sensorConnected  = false;
bool angleInitialized = false;
bool angleValid       = false;

int currentRaw = 0;
int lastRaw    = 0;

bool zeroReferenceValid = false;
int  zeroRawRef         = 0;

long accumulatedAngle = 0;
float relativeAngle   = MIN_ANGLE;

// Durasi & siklus aktual (tidak dikarang saat aktuator belum menghitung siklus fisik)
unsigned long monitoringStartMs     = 0;
unsigned long lastSessionDurationS  = 0;
unsigned long actualCycles          = 0;

// State kontrol posisi motor DRV8833
enum MotorMotionState {
  MOTOR_IDLE = 0,
  MOTOR_MOVING_FORWARD,
  MOTOR_MOVING_REVERSE,
  MOTOR_TARGET_REACHED,
  MOTOR_TIMEOUT_STOP,
  MOTOR_FAULT_STOP
};

MotorMotionState motorState = MOTOR_IDLE;
bool motorTargetActive      = false;
bool targetAngleAssigned    = false;
float targetAngleDeg        = MIN_ANGLE;
unsigned long motorStartMs  = 0;
uint8_t activeMotorSpeedPct = MOTOR_SPEED_DEFAULT;
bool pwmAttached            = false;

// State Mesin Terapi CPM Otomatis, Soft Flexing & Manual
enum TherapyMode : uint8_t {
  THERAPY_MODE_NONE = 0,
  THERAPY_MODE_MANUAL,
  THERAPY_MODE_CPM,
  THERAPY_MODE_SOFT_FLEX
};

enum TherapyStatus : uint8_t {
  THERAPY_IDLE = 0,
  THERAPY_READY,
  THERAPY_RUNNING,
  THERAPY_PAUSED,
  THERAPY_COMPLETED,
  THERAPY_STOPPED,
  THERAPY_FAULT
};

enum TherapyPhase : uint8_t {
  PHASE_NONE = 0,
  PHASE_MANUAL_TARGET,
  PHASE_INIT_TO_MIN,
  PHASE_FLEXION,
  PHASE_DWELL_FLEXION,
  PHASE_EXTENSION,
  PHASE_DWELL_EXTENSION,
  PHASE_SOFT_MOVE,
  PHASE_SOFT_DWELL,
  PHASE_RESET_HOME
};

enum TherapyCmdKind : uint8_t {
  CMD_START_MANUAL = 0,
  CMD_START_CPM,
  CMD_START_SOFT_FLEX,
  CMD_PAUSE,
  CMD_RESUME,
  CMD_STOP,
  CMD_RESET_POSITION
};

struct TherapyCommandMsg {
  TherapyCmdKind kind;
  int16_t  targetAngle;
  int16_t  minAngle;
  int16_t  maxAngle;
  uint16_t targetCycles;
  uint8_t  speedPct;
  uint16_t flexPauseSec;
  uint16_t extPauseSec;
  uint16_t durationSec;
  int16_t  stepAngle;
  uint16_t pauseSec;
};

struct AckQueueMsg {
  char command[16];
  char status[16];
  char motorState[24];
  char therapyStatus[16];
  bool hasTargetAngle;
  float targetAngle;
  char message[144];
};

struct StatusNotifyMsg {
  char message[144];
};

struct SharedDeviceSnapshot {
  bool monitoring;
  bool sensorConnected;
  bool magnetDetected;
  bool magnetTooWeak;
  bool magnetTooStrong;
  bool magnetUsable;
  bool angleInitialized;
  bool angleValid;
  bool zeroReferenceValid;
  float relativeAngle;
  bool motorActive;
  MotorMotionState motorState;
  bool targetAngleAssigned;
  float targetAngleDeg;
  unsigned long monitoringDurationSec;
  TherapyMode therapyMode;
  TherapyStatus therapyStatus;
  TherapyPhase therapyPhase;
  float therapyMinAngle;
  float therapyMaxAngle;
  uint16_t therapyCompletedCycles;
  uint16_t therapyTargetCycles;
  uint8_t therapySpeedPct;
  uint16_t therapyFlexPauseSec;
  uint16_t therapyExtPauseSec;
  uint16_t therapyDurationLimitSec;
  unsigned long therapyElapsedSec;
  unsigned long therapyRemainingSec;
  bool hasTimerLimit;
  int16_t softStartAngle;
  int16_t softEndAngle;
  uint8_t softStepDeg;
  uint16_t softPauseSec;
  uint16_t softCompletedSteps;
  uint16_t softTotalSteps;
  char deviceStatus[32];
  char sensorStatus[32];
  char magnetStatus[24];
};

TherapyMode   therapyMode             = THERAPY_MODE_NONE;
TherapyStatus therapyStatus           = THERAPY_IDLE;
TherapyPhase  therapyPhase            = PHASE_NONE;
float         therapyMinAngleDeg      = MIN_ANGLE;
float         therapyMaxAngleDeg      = 150.0f;
uint16_t      therapyCompletedCycles  = 0;
uint16_t      therapyTargetCycles     = 10;
uint8_t       therapySpeedPct         = MOTOR_SPEED_DEFAULT;
uint16_t      therapyFlexPauseSec     = 0;
uint16_t      therapyExtPauseSec      = 0;
uint16_t      therapyDurationLimitSec = 0;
unsigned long therapyElapsedActiveMs  = 0;
unsigned long therapyLastTickMs       = 0;
unsigned long dwellStartMs            = 0;
int16_t       softStartAngleDeg       = (int16_t)MIN_ANGLE;
int16_t       softEndAngleDeg         = (int16_t)MAX_ANGLE;
uint8_t       softStepDeg             = 10;
uint16_t      softPauseSec            = 0;
uint16_t      softCompletedSteps      = 0;
uint16_t      softTotalSteps          = 0;

// Sinkronisasi Dual-Core FreeRTOS (Core 1: Kontrol Motor/Sensor, Core 0: WiFi/NTP/MQTT TLS)
QueueHandle_t cmdQueue         = nullptr;
QueueHandle_t ackQueue         = nullptr;
QueueHandle_t statusEventQueue = nullptr;
TaskHandle_t  mqttTaskHandle   = nullptr;
portMUX_TYPE  snapshotMux      = portMUX_INITIALIZER_UNLOCKED;
SharedDeviceSnapshot sharedSnapshot;

volatile bool netStaConnected  = false;
volatile bool netNtpSynced     = false;
volatile bool netMqttConnected = false;

// Timer non-blocking
unsigned long lastSensorMs    = 0;
unsigned long lastOLEDMs      = 0;

// WiFi & NTP state
enum WifiStaConnState {
  WIFI_STA_STATE_IDLE = 0,
  WIFI_STA_STATE_CONNECTING,
  WIFI_STA_STATE_CONNECTED_WAIT_IP,
  WIFI_STA_STATE_GOT_IP,
  WIFI_STA_STATE_FAILED
};

bool staConfigured                        = false;
bool mqttCredsConfigured                  = false;
bool staWarnedUnconfigured                = false;
bool mqttWarnedUnconfigured               = false;
bool staWasConnected                      = false;
bool ntpStarted                           = false;
bool ntpSynced                            = false;
volatile WifiStaConnState wifiStaState    = WIFI_STA_STATE_IDLE;
volatile unsigned long lastWifiAttemptMs  = 0;
volatile unsigned long wifiLastFailMs     = 0;
volatile bool wifiEvtConnected            = false;
volatile bool wifiEvtGotIp                = false;
volatile bool wifiEvtDisconnected         = false;
volatile uint8_t wifiLastDisconnectReason = 0;
unsigned long lastNtpAttemptMs            = 0;

// MQTT state & backoff (diakses eksklusif dari Core 0 mqttNetworkTask + setupMqtt)
char mqttClientId[40]       = {0};
unsigned long mqttBackoffMs = MQTT_BACKOFF_MIN_MS;
unsigned long lastMqttAttemptMs = 0;
unsigned long lastCore0TelemetryMs = 0;
bool wasMqttConnected       = false;

// Pelacakan perubahan status untuk publish ke knee-cpm/status (Core 0)
bool statusSnapshotValid    = false;
bool lastPubSensorOk        = false;
bool lastPubMagnetOk        = false;
bool lastPubMagnetWeak      = false;
bool lastPubMagnetStrong    = false;
bool lastPubMonitoring      = false;
MotorMotionState lastPubMotorState = MOTOR_IDLE;
TherapyStatus lastPubTherapyStatus = THERAPY_IDLE;
TherapyPhase  lastPubTherapyPhase  = PHASE_NONE;
uint16_t      lastPubCycles        = 0;
String lastPubDeviceStatus  = "";
unsigned long lastStatusPubMs = 0;

// ============================================
// BUTTON CONFIGURATION
// ============================================
struct Button {
  byte pin;
  bool lastReading;
  bool stableState;
  unsigned long lastDebounce;
};

Button btnOnOff = {BUTTON_ONOFF, HIGH, HIGH, 0};
Button btnCal   = {BUTTON_CAL, HIGH, HIGH, 0};

const unsigned long debounceDelay = 50;

// Forward declarations
void enqueueStatusNotify(const char *message);
void enqueueMqttAck(const char *commandName, const char *ackStatus, const char *message);
void onMqttMessage(char *topic, byte *payload, unsigned int length);

// ============================================
// UTILITAS KREDENSIAL & STATUS
// ============================================
bool isConfiguredText(const char *val) {
  return val != nullptr && val[0] != '\0' && strncmp(val, "ISI_", 4) != 0;
}

unsigned long getMonitoringDurationSec() {
  if (monitoring) {
    return (millis() - monitoringStartMs) / 1000UL;
  }
  return lastSessionDurationS;
}

bool isMagnetUsable() {
  return sensorConnected && magnetDetected && !magnetTooStrong;
}

bool isAngleOutOfBounds() {
  if (!isMagnetUsable() || !angleValid || !isfinite(relativeAngle)) {
    return false;
  }
  return (relativeAngle < (MIN_ANGLE - ANGLE_LIMIT_DEADBAND)) ||
         (relativeAngle > (MAX_ANGLE + ANGLE_LIMIT_DEADBAND));
}

const char *getMagnetStatusStr() {
  if (!sensorConnected) {
    return "I2C ERROR";
  }
  if (!magnetDetected) {
    return "NOT FOUND";
  }
  if (magnetTooStrong) {
    return "TOO STRONG";
  }
  if (magnetTooWeak) {
    return "TOO WEAK";
  }
  return "OK";
}

const char *getSensorStatusStr() {
  if (!sensorConnected) {
    return "I2C ERROR";
  }
  if (!magnetDetected) {
    return "MAGNET MISSING ERROR";
  }
  if (magnetTooStrong) {
    return "MAGNET STRONG ERROR";
  }
  return "NORMAL";
}

const char *getDeviceStatusStr() {
  if (!sensorConnected) {
    return "SENSOR I2C ERROR";
  }
  if (!magnetDetected) {
    return "MAGNET NOT FOUND";
  }
  if (magnetTooStrong) {
    return "MAGNET STRONG ERROR";
  }
  if (!angleValid) {
    return "ANGLE INVALID";
  }
  if (isAngleOutOfBounds()) {
    return "BATAS SUDUT";
  }
  if (motorState == MOTOR_TIMEOUT_STOP) {
    return "MOTOR TIMEOUT ERROR";
  }
  if (motorState == MOTOR_FAULT_STOP) {
    return "MOTOR ERROR";
  }
  if (motorTargetActive &&
      (motorState == MOTOR_MOVING_FORWARD || motorState == MOTOR_MOVING_REVERSE)) {
    return "ACTIVE";
  }
  return "IDLE";
}

const char *getMotorStateStrFor(MotorMotionState st) {
  switch (st) {
    case MOTOR_MOVING_FORWARD: return "MOVING_FORWARD";
    case MOTOR_MOVING_REVERSE: return "MOVING_REVERSE";
    case MOTOR_TARGET_REACHED: return "TARGET_REACHED";
    case MOTOR_TIMEOUT_STOP:   return "TIMEOUT_STOP";
    case MOTOR_FAULT_STOP:     return "FAULT_STOP";
    case MOTOR_IDLE:
    default:                   return "IDLE";
  }
}

const char *getMotorStateStr() {
  return getMotorStateStrFor(motorState);
}

const char *getTherapyModeStrFor(TherapyMode m) {
  switch (m) {
    case THERAPY_MODE_CPM:       return "cpm";
    case THERAPY_MODE_MANUAL:    return "manual";
    case THERAPY_MODE_SOFT_FLEX: return "soft_flex";
    case THERAPY_MODE_NONE:
    default:                     return "none";
  }
}

TherapyStatus resolveEffectiveTherapyStatus() {
  if (therapyStatus == THERAPY_RUNNING ||
      therapyStatus == THERAPY_PAUSED ||
      therapyStatus == THERAPY_COMPLETED ||
      therapyStatus == THERAPY_STOPPED ||
      therapyStatus == THERAPY_FAULT) {
    return therapyStatus;
  }
  if (monitoring && zeroReferenceValid && isMagnetUsable() && angleValid) {
    return THERAPY_READY;
  }
  return THERAPY_IDLE;
}

const char *getTherapyStatusStrFor(TherapyStatus st) {
  switch (st) {
    case THERAPY_READY:     return "READY";
    case THERAPY_RUNNING:   return "RUNNING";
    case THERAPY_PAUSED:    return "PAUSED";
    case THERAPY_COMPLETED: return "COMPLETED";
    case THERAPY_STOPPED:   return "STOPPED";
    case THERAPY_FAULT:     return "FAULT";
    case THERAPY_IDLE:
    default:                return "IDLE";
  }
}

const char *getTherapyStatusStr() {
  return getTherapyStatusStrFor(resolveEffectiveTherapyStatus());
}

const char *getTherapyPhaseDirectionStrFor(TherapyStatus st, TherapyPhase ph, float curAngle, float tgtAngle) {
  if (st != THERAPY_RUNNING) {
    return "IDLE";
  }
  switch (ph) {
    case PHASE_FLEXION:       return "FLEXION";
    case PHASE_EXTENSION:     return "EXTENSION";
    case PHASE_DWELL_FLEXION:   return "PAUSE_FLEXION";
    case PHASE_DWELL_EXTENSION: return "PAUSE_EXTENSION";
    case PHASE_SOFT_DWELL:      return "PAUSE_STEP";
    case PHASE_RESET_HOME:      return "RESET_90";
    case PHASE_SOFT_MOVE:
      if (tgtAngle > curAngle + MOTOR_TOLERANCE_DEG) return "FLEXION";
      if (tgtAngle < curAngle - MOTOR_TOLERANCE_DEG) return "EXTENSION";
      return "HOLD";
    case PHASE_INIT_TO_MIN:
      return (curAngle > tgtAngle + MOTOR_TOLERANCE_DEG) ? "EXTENSION" : "FLEXION";
    case PHASE_MANUAL_TARGET:
      if (tgtAngle > curAngle + MOTOR_TOLERANCE_DEG) return "FLEXION";
      if (tgtAngle < curAngle - MOTOR_TOLERANCE_DEG) return "EXTENSION";
      return "HOLD";
    case PHASE_NONE:
    default:
      return "IDLE";
  }
}

unsigned long getTherapyElapsedSec() {
  return therapyElapsedActiveMs / 1000UL;
}

unsigned long getTherapyRemainingSec() {
  if (therapyDurationLimitSec == 0) {
    return 0;
  }
  unsigned long elapsedSec = getTherapyElapsedSec();
  if (elapsedSec >= therapyDurationLimitSec) {
    return 0;
  }
  return therapyDurationLimitSec - elapsedSec;
}

void setJsonTargetAngle(JsonDocument &doc) {
  if (targetAngleAssigned && isfinite(targetAngleDeg)) {
    doc["target_angle"] = roundf(targetAngleDeg * 10.0f) / 10.0f;
  } else {
    doc["target_angle"] = nullptr;
  }
}

void buildUniqueClientId() {
  uint64_t mac = ESP.getEfuseMac();
  uint32_t hi  = (uint32_t)(mac >> 32);
  uint32_t lo  = (uint32_t)(mac & 0xFFFFFFFFUL);
  snprintf(
    mqttClientId,
    sizeof(mqttClientId),
    "knee-cpm-esp32-%04X%08X",
    (unsigned int)(hi & 0xFFFFU),
    (unsigned int)lo
  );
}

// ============================================
// AS5600 SENSOR & ZERO REFERENCE (NVS)
// ============================================
bool readAS5600(byte reg, byte count, int &value) {
  Wire.beginTransmission(AS5600_ADDR);
  Wire.write(reg);

  if (Wire.endTransmission(false) != 0) {
    return false;
  }

  if (Wire.requestFrom((uint8_t)AS5600_ADDR, (uint8_t)count) != count) {
    return false;
  }

  value = 0;
  while (count--) {
    if (!Wire.available()) {
      return false;
    }
    value = (value << 8) | Wire.read();
  }

  return true;
}

bool readAngle(int &angle) {
  int raw = 0;
  if (!readAS5600(RAW_ANGLE_REG, 2, raw)) {
    return false;
  }
  angle = raw & 0x0FFF;
  return true;
}

void updateMagnetStatusFlags(int statusReg) {
  magnetDetected  = (statusReg & MAGNET_DETECTED_MASK) != 0;
  magnetTooWeak   = (statusReg & MAGNET_TOO_WEAK_MASK) != 0;
  magnetTooStrong = (statusReg & MAGNET_TOO_STRONG_MASK) != 0;
  // Kondisi magnet ideal: MD=1, ML=0, MH=0. Namun secara operasional (seperti full_code.ino),
  // bila MD=1, MH=0, dan RAW_ANGLE terbaca valid via I2C, ML=1 dicatat sebagai kualitas lemah
  // (peringatan non-fatal) agar pembacaan/kalibrasi/kontrol tidak tertolak sepihak.
  magnetHealthy   = magnetDetected && !magnetTooWeak && !magnetTooStrong;
}

void resetInvalidSensorState() {
  angleInitialized = false;
  angleValid       = false;
  accumulatedAngle = 0;
  relativeAngle    = NAN;
}

int32_t wrapSigned12BitDelta(int32_t delta) {
  while (delta >= (AS5600_COUNTS_PER_REV / 2)) {
    delta -= AS5600_COUNTS_PER_REV;
  }
  while (delta < -(AS5600_COUNTS_PER_REV / 2)) {
    delta += AS5600_COUNTS_PER_REV;
  }
  return delta;
}

float countsToCalibratedAngle(long ticks) {
  return MIN_ANGLE + ((float)ticks * 360.0f / (float)AS5600_COUNTS_PER_REV);
}

void loadZeroReferenceFromNvs() {
  if (!preferences.begin(NVS_NAMESPACE, true)) {
    zeroReferenceValid = false;
    zeroRawRef         = 0;
    Serial.println("NVS WARN: Gagal membuka namespace zero reference (read-only)");
    return;
  }

  bool storedValid = preferences.getBool(NVS_KEY_ZERO_VALID, false);
  int storedRaw    = preferences.getInt(NVS_KEY_ZERO_RAW, -1);
  preferences.end();

  if (storedValid && storedRaw >= 0 && storedRaw < AS5600_COUNTS_PER_REV) {
    zeroReferenceValid = true;
    zeroRawRef         = storedRaw;
    Serial.print("NVS OK: Zero reference dimuat RAW_ANGLE=");
    Serial.println(zeroRawRef);
  } else {
    zeroReferenceValid = false;
    zeroRawRef         = 0;
    Serial.println("NVS INFO: Belum ada zero reference tersimpan; kalibrasi nol diperlukan.");
  }
}

bool saveZeroReferenceToNvs(int rawZero) {
  if (rawZero < 0 || rawZero >= AS5600_COUNTS_PER_REV) {
    return false;
  }
  if (!preferences.begin(NVS_NAMESPACE, false)) {
    Serial.println("NVS ERROR: Gagal membuka Preferences untuk menyimpan zero reference");
    return false;
  }

  size_t wRaw   = preferences.putInt(NVS_KEY_ZERO_RAW, rawZero);
  size_t wValid = preferences.putBool(NVS_KEY_ZERO_VALID, true);
  preferences.end();

  bool ok = (wRaw > 0 && wValid > 0);
  if (!ok) {
    Serial.println("NVS ERROR: Penulisan zero reference ke NVS gagal");
  }
  return ok;
}

void logAs5600DiagOnChange(int statusReg, bool haveRaw) {
  static bool diagInit           = false;
  static bool prevConn           = false;
  static int  prevStatusReg      = -1;

  if (!diagInit || prevConn != sensorConnected || prevStatusReg != statusReg) {
    diagInit      = true;
    prevConn      = sensorConnected;
    prevStatusReg = statusReg;

    if (!sensorConnected) {
      Serial.println("AS5600 DIAG: I2C komunikasi gagal (0x36)");
    } else {
      Serial.print("AS5600 DIAG: STATUS=0x");
      if (statusReg < 16) Serial.print('0');
      Serial.print(statusReg, HEX);
      Serial.print(" MD=");
      Serial.print(magnetDetected ? 1 : 0);
      Serial.print(" ML=");
      Serial.print(magnetTooWeak ? 1 : 0);
      Serial.print(" MH=");
      Serial.print(magnetTooStrong ? 1 : 0);
      Serial.print(" RAW=");
      Serial.print(haveRaw ? currentRaw : -1);
      Serial.print(" ANG=");
      if (angleValid && isfinite(relativeAngle)) {
        Serial.println(relativeAngle, 1);
      } else {
        Serial.println("INVALID");
      }
    }
  }
}

void updateSensorTask() {
  int status = 0;
  sensorConnected = readAS5600(STATUS_REG, 1, status);
  if (!sensorConnected) {
    magnetDetected  = false;
    magnetTooWeak   = false;
    magnetTooStrong = false;
    magnetHealthy   = false;
    resetInvalidSensorState();
    logAs5600DiagOnChange(-1, false);
    return;
  }

  updateMagnetStatusFlags(status);
  // Pemeriksaan keselamatan tetap menolak bila MD=0 atau MH=1 (saturasi magnet).
  // Bila MD=1 dan MH=0 (termasuk saat ML=1), lanjut membaca RAW_ANGLE terlebih dahulu.
  if (!isMagnetUsable()) {
    resetInvalidSensorState();
    logAs5600DiagOnChange(status, false);
    return;
  }

  int nextRaw = 0;
  if (!readAngle(nextRaw) || nextRaw < 0 || nextRaw >= AS5600_COUNTS_PER_REV) {
    sensorConnected = false;
    magnetDetected  = false;
    magnetTooWeak   = false;
    magnetTooStrong = false;
    magnetHealthy   = false;
    resetInvalidSensorState();
    logAs5600DiagOnChange(-1, false);
    return;
  }
  currentRaw = nextRaw;

  if (!angleInitialized) {
    int refRaw = zeroReferenceValid ? zeroRawRef : 0;
    int32_t initialDelta = wrapSigned12BitDelta((int32_t)currentRaw - (int32_t)refRaw);
    accumulatedAngle = (long)initialDelta * (long)ANGLE_DIRECTION;
    lastRaw          = currentRaw;
    angleInitialized = true;
    angleValid       = true;
    relativeAngle    = countsToCalibratedAngle(accumulatedAngle);
    logAs5600DiagOnChange(status, true);
    return;
  }

  int32_t difference = wrapSigned12BitDelta((int32_t)currentRaw - (int32_t)lastRaw);

  accumulatedAngle += (long)difference * (long)ANGLE_DIRECTION;
  lastRaw           = currentRaw;
  angleValid        = true;
  relativeAngle     = countsToCalibratedAngle(accumulatedAngle);
  logAs5600DiagOnChange(status, true);
}

// ============================================
// BUTTON DEBOUNCE
// ============================================
bool buttonPressed(Button &btn) {
  bool reading = digitalRead(btn.pin);

  if (reading != btn.lastReading) {
    btn.lastDebounce = millis();
  }

  if (millis() - btn.lastDebounce > debounceDelay) {
    if (reading != btn.stableState) {
      btn.stableState = reading;

      if (btn.stableState == LOW) {
        btn.lastReading = reading;
        return true;
      }
    }
  }

  btn.lastReading = reading;
  return false;
}

// ============================================
// MONITORING CONTROL & CALIBRATION ZERO
// ============================================
// Forward declarations motor safety stop
void motorStop();
void stopMotorWithReason(MotorMotionState nextState, const char *statusMsg, bool publishNow);

void enqueueStatusNotify(const char *message) {
  if (statusEventQueue == nullptr || message == nullptr || message[0] == '\0') {
    return;
  }
  StatusNotifyMsg msg;
  strncpy(msg.message, message, sizeof(msg.message) - 1);
  msg.message[sizeof(msg.message) - 1] = '\0';
  xQueueSend(statusEventQueue, &msg, 0);
}

void enqueueMqttAck(const char *commandName, const char *ackStatus, const char *message) {
  if (ackQueue == nullptr) {
    return;
  }
  AckQueueMsg msg;
  memset(&msg, 0, sizeof(msg));
  strncpy(msg.command, (commandName != nullptr && commandName[0] != '\0') ? commandName : "UNKNOWN", sizeof(msg.command) - 1);
  strncpy(msg.status, (ackStatus != nullptr) ? ackStatus : "error", sizeof(msg.status) - 1);
  strncpy(msg.motorState, getMotorStateStr(), sizeof(msg.motorState) - 1);
  strncpy(msg.therapyStatus, getTherapyStatusStr(), sizeof(msg.therapyStatus) - 1);
  msg.hasTargetAngle = targetAngleAssigned && isfinite(targetAngleDeg);
  msg.targetAngle    = msg.hasTargetAngle ? (roundf(targetAngleDeg * 10.0f) / 10.0f) : 0.0f;
  strncpy(msg.message, (message != nullptr) ? message : "", sizeof(msg.message) - 1);
  xQueueSend(ackQueue, &msg, 0);
}

void setMonitoring(bool state) {
  monitoring = state;

  if (monitoring) {
    // Pertahankan sudut relatif & zero reference (tidak boleh reset ke 90° saat ON)
    actualCycles         = 0;
    monitoringStartMs    = millis();
    lastSessionDurationS = 0;
    if (therapyStatus == THERAPY_IDLE ||
        therapyStatus == THERAPY_COMPLETED ||
        therapyStatus == THERAPY_STOPPED ||
        therapyStatus == THERAPY_FAULT) {
      therapyStatus = THERAPY_IDLE;
      therapyPhase  = PHASE_NONE;
      therapyMode   = THERAPY_MODE_NONE;
    }
    Serial.println("MONITORING ON");
    enqueueStatusNotify("Monitoring sensor AS5600 diaktifkan (siap terapi)");
  } else {
    // Pastikan motor segera berhenti & sesi aktif/paused dibatalkan tanpa menghitung siklus tidak lengkap
    bool hadActiveSession = (therapyStatus == THERAPY_RUNNING || therapyStatus == THERAPY_PAUSED);
    if (motorTargetActive ||
        motorState == MOTOR_MOVING_FORWARD ||
        motorState == MOTOR_MOVING_REVERSE) {
      stopMotorWithReason(MOTOR_IDLE, "MONITORING OFF: Motor dihentikan & target dibatalkan", false);
    } else {
      motorStop();
      motorTargetActive   = false;
      targetAngleAssigned = false;
      if (motorState != MOTOR_FAULT_STOP && motorState != MOTOR_TIMEOUT_STOP) {
        motorState = MOTOR_IDLE;
      }
    }
    if (hadActiveSession) {
      therapyStatus = THERAPY_STOPPED;
      therapyPhase  = PHASE_NONE;
    } else if (therapyStatus == THERAPY_READY) {
      therapyStatus = THERAPY_IDLE;
    }
    lastSessionDurationS = (millis() - monitoringStartMs) / 1000UL;
    Serial.println("MONITORING OFF");
    enqueueStatusNotify("Monitoring sensor AS5600 dimatikan (IDLE)");
  }
}

bool calibrateAt90() {
  // Hentikan motor & batalkan sesi aktif sebelum mengambil referensi kalibrasi baru
  stopMotorWithReason(MOTOR_IDLE, nullptr, false);
  targetAngleAssigned = false;
  if (therapyStatus == THERAPY_RUNNING || therapyStatus == THERAPY_PAUSED) {
    therapyStatus = THERAPY_STOPPED;
  } else {
    therapyStatus = THERAPY_IDLE;
  }
  therapyPhase = PHASE_NONE;
  therapyMode  = THERAPY_MODE_NONE;

  int status = 0;
  sensorConnected = readAS5600(STATUS_REG, 1, status);
  if (!sensorConnected) {
    magnetDetected  = false;
    magnetTooWeak   = false;
    magnetTooStrong = false;
    magnetHealthy   = false;
    resetInvalidSensorState();
    Serial.println("CALIBRATION FAILED: AS5600 I2C error");
    return false;
  }

  updateMagnetStatusFlags(status);
  if (!isMagnetUsable()) {
    resetInvalidSensorState();
    Serial.print("CALIBRATION FAILED: Status magnet ");
    Serial.println(getMagnetStatusStr());
    return false;
  }

  int rawSample = 0;
  if (!readAngle(rawSample) || rawSample < 0 || rawSample >= AS5600_COUNTS_PER_REV) {
    sensorConnected = false;
    magnetDetected  = false;
    magnetTooWeak   = false;
    magnetTooStrong = false;
    magnetHealthy   = false;
    resetInvalidSensorState();
    Serial.println("CALIBRATION FAILED: Gagal membaca RAW_ANGLE");
    return false;
  }

  if (magnetTooWeak) {
    Serial.println("CALIBRATION WARN: MD=1 dengan ML=1 (medan magnet lemah); kalibrasi dilanjutkan dari RAW_ANGLE valid.");
  }

  currentRaw         = rawSample;
  lastRaw            = rawSample;
  zeroRawRef         = rawSample;
  zeroReferenceValid = true;
  accumulatedAngle   = 0;
  relativeAngle      = MIN_ANGLE;
  angleInitialized   = true;
  angleValid         = true;

  bool nvsSaved = saveZeroReferenceToNvs(zeroRawRef);

  Serial.print("CALIBRATION SUCCESS: 90.0 DEG at RAW_ANGLE=");
  Serial.print(zeroRawRef);
  Serial.println(nvsSaved ? " (NVS saved)" : " (NVS warn: RAM only)");
  enqueueStatusNotify("Kalibrasi AS5600 berhasil (posisi lurus diset 90.0 deg, tersimpan di NVS)");
  return true;
}

// ============================================
// DRIVER MOTOR DC DRV8833 (PWM LEDC) & KONTROL POSISI CLOSED-LOOP
// ============================================
uint8_t getMotorPwmDuty() {
  uint8_t pct = activeMotorSpeedPct;
  if (pct < MOTOR_SPEED_MIN_PCT) pct = MOTOR_SPEED_MIN_PCT;
  if (pct > MOTOR_SPEED_MAX_PCT) pct = MOTOR_SPEED_MAX_PCT;
  return (uint8_t)lroundf((float)pct * 255.0f / 100.0f);
}

void writeMotorPwmPair(uint8_t in1Duty, uint8_t in2Duty) {
  if (pwmAttached) {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
    ledcWrite(MOTOR_IN1, in1Duty);
    ledcWrite(MOTOR_IN2, in2Duty);
#else
    ledcWrite(0, in1Duty);
    ledcWrite(1, in2Duty);
#endif
  } else {
    digitalWrite(MOTOR_IN1, in1Duty > 0 ? HIGH : LOW);
    digitalWrite(MOTOR_IN2, in2Duty > 0 ? HIGH : LOW);
  }
}

void motorForward() {
  writeMotorPwmPair(getMotorPwmDuty(), 0);
  digitalWrite(MOTOR_SLEEP, HIGH);
}

void motorReverse() {
  writeMotorPwmPair(0, getMotorPwmDuty());
  digitalWrite(MOTOR_SLEEP, HIGH);
}

void motorStop() {
  writeMotorPwmPair(0, 0);
  digitalWrite(MOTOR_SLEEP, LOW);
}

void initMotorDriverSafe() {
  // Set level LOW terlebih dahulu sebelum pinMode OUTPUT untuk mencegah pulsa sesaat saat boot/reset
  digitalWrite(MOTOR_IN1, LOW);
  digitalWrite(MOTOR_IN2, LOW);
  digitalWrite(MOTOR_SLEEP, LOW);

  pinMode(MOTOR_IN1, OUTPUT);
  pinMode(MOTOR_IN2, OUTPUT);
  pinMode(MOTOR_SLEEP, OUTPUT);

#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  pwmAttached = ledcAttach(MOTOR_IN1, MOTOR_PWM_FREQ_HZ, MOTOR_PWM_RES_BITS) &&
                ledcAttach(MOTOR_IN2, MOTOR_PWM_FREQ_HZ, MOTOR_PWM_RES_BITS);
#else
  ledcSetup(0, MOTOR_PWM_FREQ_HZ, MOTOR_PWM_RES_BITS);
  ledcSetup(1, MOTOR_PWM_FREQ_HZ, MOTOR_PWM_RES_BITS);
  ledcAttachPin(MOTOR_IN1, 0);
  ledcAttachPin(MOTOR_IN2, 1);
  pwmAttached = true;
#endif

  motorStop();
  motorTargetActive   = false;
  targetAngleAssigned = false;
  motorState          = MOTOR_IDLE;
  targetAngleDeg      = MIN_ANGLE;
  activeMotorSpeedPct = MOTOR_SPEED_DEFAULT;
}

bool isMotorMotionActive() {
  return motorTargetActive ||
         motorState == MOTOR_MOVING_FORWARD ||
         motorState == MOTOR_MOVING_REVERSE;
}

void stopMotorWithReason(MotorMotionState nextState, const char *statusMsg, bool publishNow) {
  motorStop();
  motorTargetActive = false;
  motorState        = nextState;
  if (nextState == MOTOR_IDLE) {
    targetAngleAssigned = false;
  }

  if (statusMsg != nullptr && statusMsg[0] != '\0') {
    Serial.println(statusMsg);
    if (publishNow) {
      enqueueStatusNotify(statusMsg);
    }
  }
}

bool canRunMotorSafely(const char *&failReason) {
  if (!monitoring) {
    failReason = "Monitoring belum aktif (OFF)";
    return false;
  }
  if (!sensorConnected) {
    failReason = "Sensor AS5600 I2C terputus";
    return false;
  }
  if (!magnetDetected) {
    failReason = "Magnet AS5600 tidak terdeteksi (MD=0)";
    return false;
  }
  if (magnetTooStrong) {
    failReason = "Medan magnet AS5600 terlalu kuat (MH=1)";
    return false;
  }
  if (!angleValid || !angleInitialized || !isfinite(relativeAngle)) {
    failReason = "Pembacaan sudut AS5600 tidak valid";
    return false;
  }
  if (!zeroReferenceValid) {
    failReason = "Referensi 90 deg NVS belum dikalibrasi";
    return false;
  }
  if (isAngleOutOfBounds()) {
    failReason = "Sudut aktual melewati batas keselamatan 89-181 deg";
    return false;
  }
  failReason = "";
  return true;
}

void driveMotorTowardTarget(float errorDeg) {
  bool needIncrease = (errorDeg > MOTOR_TOLERANCE_DEG);
  bool useReverse   = INCREASE_USES_REVERSE ? needIncrease : !needIncrease;

  if (useReverse) {
    motorReverse();
    motorState = MOTOR_MOVING_REVERSE;
  } else {
    motorForward();
    motorState = MOTOR_MOVING_FORWARD;
  }
}

bool startManualTarget(float desiredAngleDeg, uint8_t speedPct, const char *&rejectReason) {
  if (!isfinite(desiredAngleDeg) || desiredAngleDeg < MIN_ANGLE || desiredAngleDeg > MAX_ANGLE) {
    motorStop();
    motorTargetActive   = false;
    targetAngleAssigned = false;
    rejectReason = "Target sudut di luar rentang operasional 90-180 deg";
    return false;
  }

  const char *safetyFail = nullptr;
  if (!canRunMotorSafely(safetyFail)) {
    stopMotorWithReason(MOTOR_FAULT_STOP, safetyFail, true);
    therapyMode   = THERAPY_MODE_MANUAL;
    therapyStatus = THERAPY_FAULT;
    therapyPhase  = PHASE_NONE;
    rejectReason  = safetyFail;
    return false;
  }

  activeMotorSpeedPct     = speedPct;
  therapySpeedPct         = speedPct;
  therapyMode             = THERAPY_MODE_MANUAL;
  therapyMinAngleDeg      = MIN_ANGLE;
  therapyMaxAngleDeg      = desiredAngleDeg;
  therapyTargetCycles     = 1;
  therapyCompletedCycles  = 0;
  therapyFlexPauseSec     = 0;
  therapyExtPauseSec      = 0;
  therapyDurationLimitSec = 0;
  therapyElapsedActiveMs  = 0;
  therapyLastTickMs       = millis();

  targetAngleDeg      = desiredAngleDeg;
  targetAngleAssigned = true;

  float err = targetAngleDeg - relativeAngle;
  if (fabsf(err) <= MOTOR_TOLERANCE_DEG) {
    stopMotorWithReason(MOTOR_TARGET_REACHED, "Sudut sudah berada di dalam toleransi target", false);
    therapyStatus = THERAPY_COMPLETED;
    therapyPhase  = PHASE_NONE;
    rejectReason  = "";
    return true;
  }

  therapyStatus     = THERAPY_RUNNING;
  therapyPhase      = PHASE_MANUAL_TARGET;
  motorTargetActive = true;
  motorStartMs      = millis();
  driveMotorTowardTarget(err);
  rejectReason = "";
  return true;
}

bool startCpmSession(const TherapyCommandMsg &cmd, const char *&rejectReason) {
  if (cmd.minAngle < (int16_t)MIN_ANGLE || cmd.maxAngle > (int16_t)MAX_ANGLE || cmd.minAngle >= cmd.maxAngle) {
    rejectReason = "Rentang ROM harus memenuhi 90 <= min_angle < max_angle <= 180";
    return false;
  }
  if (cmd.targetCycles < 1 || cmd.targetCycles > CPM_MAX_CYCLES) {
    rejectReason = "target_cycles harus bilangan bulat 1-500";
    return false;
  }
  if (cmd.speedPct < MOTOR_SPEED_MIN_PCT || cmd.speedPct > MOTOR_SPEED_MAX_PCT) {
    rejectReason = "speed_pct harus 60-100%";
    return false;
  }
  if (cmd.flexPauseSec > CPM_MAX_PAUSE_SEC || cmd.extPauseSec > CPM_MAX_PAUSE_SEC) {
    rejectReason = "Durasi jeda fleksi/ekstensi maksimal 30 detik";
    return false;
  }
  if (cmd.durationSec > CPM_MAX_DURATION_SEC) {
    rejectReason = "Durasi timer terapi maksimal 3600 detik";
    return false;
  }

  const char *safetyFail = nullptr;
  if (!canRunMotorSafely(safetyFail)) {
    stopMotorWithReason(MOTOR_FAULT_STOP, safetyFail, true);
    therapyMode   = THERAPY_MODE_CPM;
    therapyStatus = THERAPY_FAULT;
    therapyPhase  = PHASE_NONE;
    rejectReason  = safetyFail;
    return false;
  }

  therapyMode             = THERAPY_MODE_CPM;
  therapyStatus           = THERAPY_RUNNING;
  therapyMinAngleDeg      = (float)cmd.minAngle;
  therapyMaxAngleDeg      = (float)cmd.maxAngle;
  therapyTargetCycles     = cmd.targetCycles;
  therapyCompletedCycles  = 0;
  therapySpeedPct         = cmd.speedPct;
  activeMotorSpeedPct     = cmd.speedPct;
  therapyFlexPauseSec     = cmd.flexPauseSec;
  therapyExtPauseSec      = cmd.extPauseSec;
  therapyDurationLimitSec = cmd.durationSec;
  therapyElapsedActiveMs  = 0;
  therapyLastTickMs       = millis();
  actualCycles            = 0;

  // Pastikan setiap siklus dimulai dari posisi minimum ROM (0 deg klinis / minAngle HW)
  if (fabsf(relativeAngle - therapyMinAngleDeg) <= MOTOR_TOLERANCE_DEG) {
    therapyPhase        = PHASE_FLEXION;
    targetAngleDeg      = therapyMaxAngleDeg;
    targetAngleAssigned = true;
  } else {
    therapyPhase        = PHASE_INIT_TO_MIN;
    targetAngleDeg      = therapyMinAngleDeg;
    targetAngleAssigned = true;
  }

  motorTargetActive = true;
  motorStartMs      = millis();
  driveMotorTowardTarget(targetAngleDeg - relativeAngle);
  rejectReason = "";
  return true;
}

void beginCpmStrokeTo(TherapyPhase nextPhase, float nextTargetDeg, unsigned long nowMs) {
  therapyPhase        = nextPhase;
  targetAngleDeg      = nextTargetDeg;
  targetAngleAssigned = true;
  motorTargetActive   = true;
  motorStartMs        = nowMs;

  float err = targetAngleDeg - relativeAngle;
  if (fabsf(err) > MOTOR_TOLERANCE_DEG) {
    driveMotorTowardTarget(err);
  }
}

float computeSoftFlexTargetForStage(uint16_t stageIndex) {
  long stepDelta = (long)stageIndex * (long)softStepDeg;
  if (softStartAngleDeg < softEndAngleDeg) {
    long cand = (long)softStartAngleDeg + stepDelta;
    return (cand >= (long)softEndAngleDeg) ? (float)softEndAngleDeg : (float)cand;
  }
  long cand = (long)softStartAngleDeg - stepDelta;
  return (cand <= (long)softEndAngleDeg) ? (float)softEndAngleDeg : (float)cand;
}

bool startSoftFlexSession(const TherapyCommandMsg &cmd, const char *&rejectReason) {
  if (cmd.minAngle < (int16_t)MIN_ANGLE || cmd.minAngle > (int16_t)MAX_ANGLE ||
      cmd.maxAngle < (int16_t)MIN_ANGLE || cmd.maxAngle > (int16_t)MAX_ANGLE ||
      cmd.minAngle == cmd.maxAngle) {
    rejectReason = "start_angle dan end_angle harus berada di 90-180 deg dan tidak boleh sama";
    return false;
  }
  if (cmd.stepAngle < 1 || cmd.stepAngle > SOFT_FLEX_MAX_STEP_DEG) {
    rejectReason = "step_angle harus bilangan bulat 1-90 deg";
    return false;
  }
  if (cmd.pauseSec > SOFT_FLEX_MAX_PAUSE_SEC) {
    rejectReason = "pause_sec maksimal 60 detik";
    return false;
  }
  if (cmd.speedPct < MOTOR_SPEED_MIN_PCT || cmd.speedPct > MOTOR_SPEED_MAX_PCT) {
    rejectReason = "speed_pct harus 60-100%";
    return false;
  }

  const char *safetyFail = nullptr;
  if (!canRunMotorSafely(safetyFail)) {
    stopMotorWithReason(MOTOR_FAULT_STOP, safetyFail, true);
    therapyMode   = THERAPY_MODE_SOFT_FLEX;
    therapyStatus = THERAPY_FAULT;
    therapyPhase  = PHASE_NONE;
    rejectReason  = safetyFail;
    return false;
  }

  softStartAngleDeg  = cmd.minAngle;
  softEndAngleDeg    = cmd.maxAngle;
  softStepDeg        = (uint8_t)cmd.stepAngle;
  softPauseSec       = cmd.pauseSec;
  softCompletedSteps = 0;
  uint16_t spanDeg   = (uint16_t)abs((int)softEndAngleDeg - (int)softStartAngleDeg);
  uint16_t intervals = (spanDeg + (uint16_t)softStepDeg - 1U) / (uint16_t)softStepDeg;
  softTotalSteps     = 1U + intervals;

  therapyMode             = THERAPY_MODE_SOFT_FLEX;
  therapyStatus           = THERAPY_RUNNING;
  therapyPhase            = PHASE_SOFT_MOVE;
  therapyMinAngleDeg      = (float)min(softStartAngleDeg, softEndAngleDeg);
  therapyMaxAngleDeg      = (float)max(softStartAngleDeg, softEndAngleDeg);
  therapySpeedPct         = cmd.speedPct;
  activeMotorSpeedPct     = cmd.speedPct;
  therapyDurationLimitSec = 0;
  therapyElapsedActiveMs  = 0;
  therapyLastTickMs       = millis();

  targetAngleDeg      = (float)softStartAngleDeg;
  targetAngleAssigned = true;
  motorTargetActive   = true;
  motorStartMs        = millis();

  float err = targetAngleDeg - relativeAngle;
  if (fabsf(err) > MOTOR_TOLERANCE_DEG) {
    driveMotorTowardTarget(err);
  }
  rejectReason = "";
  return true;
}

bool startResetPositionToStraight(const char *&rejectReason) {
  const char *safetyFail = nullptr;
  if (!canRunMotorSafely(safetyFail)) {
    stopMotorWithReason(MOTOR_FAULT_STOP, safetyFail, true);
    therapyStatus = THERAPY_FAULT;
    therapyPhase  = PHASE_NONE;
    rejectReason  = safetyFail;
    return false;
  }

  // Pertahankan kalibrasi NVS dan catatan progres sesi; hanya kembalikan mekanisme ke 90 deg lurus
  activeMotorSpeedPct = MOTOR_SPEED_DEFAULT;
  targetAngleDeg      = MIN_ANGLE;
  targetAngleAssigned = true;

  float err = targetAngleDeg - relativeAngle;
  if (fabsf(err) <= MOTOR_TOLERANCE_DEG) {
    stopMotorWithReason(MOTOR_TARGET_REACHED, "RESET 90°: Mekanisme sudah berada pada posisi lurus 90 deg", false);
    therapyStatus = THERAPY_READY;
    therapyPhase  = PHASE_NONE;
    rejectReason  = "";
    return true;
  }

  therapyStatus     = THERAPY_RUNNING;
  therapyPhase      = PHASE_RESET_HOME;
  motorTargetActive = true;
  motorStartMs      = millis();
  driveMotorTowardTarget(err);
  rejectReason = "";
  return true;
}

void advanceSoftFlexOrFinish(unsigned long nowMs) {
  softCompletedSteps += 1;
  bool atEndpoint = (softCompletedSteps >= softTotalSteps) ||
                    (fabsf(targetAngleDeg - (float)softEndAngleDeg) <= 0.05f);

  if (atEndpoint) {
    softCompletedSteps = softTotalSteps;
    stopMotorWithReason(MOTOR_TARGET_REACHED, "SOFT FLEXING SELESAI: Endpoint sudut tercapai", true);
    therapyStatus = THERAPY_COMPLETED;
    therapyPhase  = PHASE_NONE;
    return;
  }

  if (softPauseSec > 0) {
    motorStop();
    motorTargetActive = false;
    therapyPhase      = PHASE_SOFT_DWELL;
    dwellStartMs      = nowMs;
    motorState        = MOTOR_IDLE;
    return;
  }

  float nextTarget    = computeSoftFlexTargetForStage(softCompletedSteps);
  therapyPhase        = PHASE_SOFT_MOVE;
  targetAngleDeg      = nextTarget;
  targetAngleAssigned = true;
  motorTargetActive   = true;
  motorStartMs        = nowMs;
  float err = targetAngleDeg - relativeAngle;
  if (fabsf(err) > MOTOR_TOLERANCE_DEG) {
    driveMotorTowardTarget(err);
  }
}

void completeCpmCycleAndAdvance(unsigned long nowMs) {
  therapyCompletedCycles += 1;
  actualCycles = therapyCompletedCycles;

  if (therapyCompletedCycles >= therapyTargetCycles) {
    stopMotorWithReason(MOTOR_TARGET_REACHED, "CPM COMPLETED: Seluruh target siklus selesai", true);
    therapyStatus = THERAPY_COMPLETED;
    therapyPhase  = PHASE_NONE;
    return;
  }

  // Mulai siklus berikutnya ke posisi maksimum ROM dengan timeout gerak baru 7000 ms
  beginCpmStrokeTo(PHASE_FLEXION, therapyMaxAngleDeg, nowMs);
  enqueueStatusNotify("Siklus CPM selesai, melanjutkan ke siklus berikutnya");
}

void updateMotorControlTask() {
  unsigned long nowMs = millis();

  // Akumulasi timer sesi aktif hanya saat RUNNING (berhenti saat PAUSED/STOPPED/FAULT/COMPLETED)
  if (therapyStatus == THERAPY_RUNNING) {
    unsigned long deltaMs = nowMs - therapyLastTickMs;
    therapyLastTickMs = nowMs;
    therapyElapsedActiveMs += deltaMs;

    if (therapyMode == THERAPY_MODE_CPM &&
        therapyDurationLimitSec > 0 &&
        (therapyElapsedActiveMs / 1000UL) >= (unsigned long)therapyDurationLimitSec) {
      stopMotorWithReason(MOTOR_TARGET_REACHED, "CPM TIMER COMPLETED: Batas durasi terapi tercapai", true);
      therapyStatus = THERAPY_COMPLETED;
      therapyPhase  = PHASE_NONE;
      return;
    }
  } else {
    therapyLastTickMs = nowMs;
  }

  // Tangani jeda dwell non-blocking di puncak fleksi/ekstensi (CPM) atau jeda tahap (Soft Flexing)
  if (therapyStatus == THERAPY_RUNNING &&
      (therapyMode == THERAPY_MODE_CPM || therapyMode == THERAPY_MODE_SOFT_FLEX)) {
    if (!monitoring) {
      stopMotorWithReason(MOTOR_IDLE, "SAFETY STOP: Monitoring dimatikan, sesi dibatalkan", true);
      therapyStatus = THERAPY_STOPPED;
      therapyPhase  = PHASE_NONE;
      return;
    }
    if (!isMagnetUsable() || !angleValid || !angleInitialized || !isfinite(relativeAngle)) {
      stopMotorWithReason(MOTOR_FAULT_STOP, "SAFETY STOP: Sensor/magnet AS5600 tidak aman (I2C/MD=0/MH=1), terapi berhenti", true);
      therapyStatus = THERAPY_FAULT;
      therapyPhase  = PHASE_NONE;
      return;
    }
    if (isAngleOutOfBounds()) {
      stopMotorWithReason(MOTOR_FAULT_STOP, "SAFETY STOP: Sudut melewati batas keselamatan 89-181 deg", true);
      therapyStatus = THERAPY_FAULT;
      therapyPhase  = PHASE_NONE;
      return;
    }

    if (therapyMode == THERAPY_MODE_SOFT_FLEX && therapyPhase == PHASE_SOFT_DWELL) {
      motorStop();
      motorTargetActive = false;
      if (nowMs - dwellStartMs >= (unsigned long)softPauseSec * 1000UL) {
        float nextTarget    = computeSoftFlexTargetForStage(softCompletedSteps);
        therapyPhase        = PHASE_SOFT_MOVE;
        targetAngleDeg      = nextTarget;
        targetAngleAssigned = true;
        motorTargetActive   = true;
        motorStartMs        = nowMs;
        float errSoft = targetAngleDeg - relativeAngle;
        if (fabsf(errSoft) > MOTOR_TOLERANCE_DEG) {
          driveMotorTowardTarget(errSoft);
        }
      }
      return;
    }

    if (therapyPhase == PHASE_DWELL_FLEXION) {
      motorStop();
      motorTargetActive = false;
      if (nowMs - dwellStartMs >= (unsigned long)therapyFlexPauseSec * 1000UL) {
        beginCpmStrokeTo(PHASE_EXTENSION, therapyMinAngleDeg, nowMs);
      }
      return;
    }

    if (therapyPhase == PHASE_DWELL_EXTENSION) {
      motorStop();
      motorTargetActive = false;
      if (nowMs - dwellStartMs >= (unsigned long)therapyExtPauseSec * 1000UL) {
        completeCpmCycleAndAdvance(nowMs);
      }
      return;
    }
  }

  if (!motorTargetActive) {
    // Jaga driver selalu dalam kondisi berhenti jika tidak ada target aktif
    motorStop();
    return;
  }

  // 1. Safety guard: hentikan seketika bila monitoring dimatikan
  if (!monitoring) {
    stopMotorWithReason(MOTOR_IDLE, "SAFETY STOP: Monitoring dimatikan, target dibatalkan", true);
    if (therapyStatus == THERAPY_RUNNING) {
      therapyStatus = THERAPY_STOPPED;
      therapyPhase  = PHASE_NONE;
    }
    return;
  }

  // 2. Safety guard: hentikan bila I2C gagal, magnet hilang (MD=0), terlalu kuat (MH=1), atau sudut invalid
  if (!isMagnetUsable() || !angleValid || !angleInitialized || !isfinite(relativeAngle)) {
    stopMotorWithReason(MOTOR_FAULT_STOP, "SAFETY STOP: Sensor/magnet AS5600 tidak aman (I2C/MD=0/MH=1), motor berhenti", true);
    if (therapyStatus == THERAPY_RUNNING) {
      therapyStatus = THERAPY_FAULT;
      therapyPhase  = PHASE_NONE;
    }
    return;
  }

  // 3. Safety guard: batas keselamatan software 89-181 deg
  if (isAngleOutOfBounds()) {
    stopMotorWithReason(MOTOR_FAULT_STOP, "SAFETY STOP: Sudut melewati batas keselamatan 89-181 deg", true);
    if (therapyStatus == THERAPY_RUNNING) {
      therapyStatus = THERAPY_FAULT;
      therapyPhase  = PHASE_NONE;
    }
    return;
  }

  // 4. Cek pencapaian target posisi aktif (toleransi +/- 1.0 deg)
  float err = targetAngleDeg - relativeAngle;
  if (fabsf(err) <= MOTOR_TOLERANCE_DEG) {
    if (therapyMode == THERAPY_MODE_CPM && therapyStatus == THERAPY_RUNNING) {
      motorStop();
      motorTargetActive = false;

      if (therapyPhase == PHASE_INIT_TO_MIN) {
        beginCpmStrokeTo(PHASE_FLEXION, therapyMaxAngleDeg, nowMs);
        return;
      }

      if (therapyPhase == PHASE_FLEXION) {
        if (therapyFlexPauseSec > 0) {
          therapyPhase = PHASE_DWELL_FLEXION;
          dwellStartMs = nowMs;
          motorState   = MOTOR_IDLE;
        } else {
          beginCpmStrokeTo(PHASE_EXTENSION, therapyMinAngleDeg, nowMs);
        }
        return;
      }

      if (therapyPhase == PHASE_EXTENSION) {
        if (therapyExtPauseSec > 0) {
          therapyPhase = PHASE_DWELL_EXTENSION;
          dwellStartMs = nowMs;
          motorState   = MOTOR_IDLE;
        } else {
          completeCpmCycleAndAdvance(nowMs);
        }
        return;
      }
    }

    if (therapyMode == THERAPY_MODE_SOFT_FLEX &&
        therapyStatus == THERAPY_RUNNING &&
        therapyPhase == PHASE_SOFT_MOVE) {
      advanceSoftFlexOrFinish(nowMs);
      return;
    }

    if (therapyPhase == PHASE_RESET_HOME) {
      stopMotorWithReason(MOTOR_TARGET_REACHED, "RESET 90°: Mekanisme kembali ke posisi lurus 90 deg", true);
      therapyStatus = THERAPY_READY;
      therapyPhase  = PHASE_NONE;
      return;
    }

    stopMotorWithReason(MOTOR_TARGET_REACHED, "TARGET REACHED: Posisi target tercapai, motor berhenti", true);
    if (therapyStatus == THERAPY_RUNNING) {
      therapyStatus = THERAPY_COMPLETED;
      therapyPhase  = PHASE_NONE;
    }
    return;
  }

  // 5. Safety guard: timeout maksimum 7000 ms per langkah gerak
  if (nowMs - motorStartMs >= MOTOR_TIMEOUT_MS) {
    stopMotorWithReason(MOTOR_TIMEOUT_STOP, "SAFETY STOP: Timeout gerak 7000 ms tercapai", true);
    if (therapyStatus == THERAPY_RUNNING) {
      therapyStatus = THERAPY_FAULT;
      therapyPhase  = PHASE_NONE;
    }
    return;
  }

  // 6. Kendalikan arah motor DRV8833 sesuai selisih target dan sudut aktual
  driveMotorTowardTarget(err);
}

void executeTherapyCommand(const TherapyCommandMsg &cmd) {
  const char *rejectReason = nullptr;
  switch (cmd.kind) {
    case CMD_START_MANUAL:
      if (!startManualTarget((float)cmd.targetAngle, cmd.speedPct, rejectReason)) {
        enqueueMqttAck("START", "rejected", rejectReason);
      } else if (motorState == MOTOR_TARGET_REACHED) {
        enqueueMqttAck("START", "accepted", "Target manual sudah berada dalam toleransi (+/- 1 deg)");
        enqueueStatusNotify("Target manual sudah tercapai");
      } else {
        enqueueMqttAck("START", "accepted", "Motor DRV8833 bergerak menuju target manual");
        enqueueStatusNotify("Gerakan target manual dimulai");
      }
      break;

    case CMD_START_CPM:
      if (!startCpmSession(cmd, rejectReason)) {
        enqueueMqttAck("START", "rejected", rejectReason);
      } else {
        enqueueMqttAck("START", "accepted", "Sesi terapi CPM otomatis dimulai");
        enqueueStatusNotify("Terapi CPM otomatis RUNNING");
      }
      break;

    case CMD_START_SOFT_FLEX:
      if (!startSoftFlexSession(cmd, rejectReason)) {
        enqueueMqttAck("START", "rejected", rejectReason);
      } else {
        enqueueMqttAck("START", "accepted", "Sesi terapi Soft Flexing dimulai");
        enqueueStatusNotify("Terapi Soft Flexing RUNNING");
      }
      break;

    case CMD_RESET_POSITION:
      if (!startResetPositionToStraight(rejectReason)) {
        enqueueMqttAck("RESET_POSITION", "rejected", rejectReason);
      } else if (therapyStatus == THERAPY_READY && motorState == MOTOR_TARGET_REACHED) {
        enqueueMqttAck("RESET_POSITION", "accepted", "Mekanisme sudah berada pada posisi lurus 90 deg");
        enqueueStatusNotify("Posisi lurus 90 deg siap (READY)");
      } else {
        enqueueMqttAck("RESET_POSITION", "accepted", "Motor DRV8833 mengembalikan mekanisme ke 90 deg lurus");
        enqueueStatusNotify("Reset posisi lurus 90 deg berjalan");
      }
      break;

    case CMD_PAUSE:
      if (therapyStatus != THERAPY_RUNNING) {
        enqueueMqttAck("PAUSE", "rejected", "Tidak ada sesi terapi yang sedang berjalan");
        return;
      }
      stopMotorWithReason(MOTOR_IDLE, "THERAPY PAUSED: Gerakan dijeda, progres dipertahankan", false);
      therapyStatus = THERAPY_PAUSED;
      enqueueMqttAck("PAUSE", "accepted", "Terapi dijeda (progres dipertahankan)");
      enqueueStatusNotify("Terapi dijeda (PAUSED)");
      break;

    case CMD_RESUME: {
      if (therapyStatus != THERAPY_PAUSED ||
          (therapyMode != THERAPY_MODE_CPM && therapyMode != THERAPY_MODE_SOFT_FLEX)) {
        enqueueMqttAck("RESUME", "rejected", "Tidak ada sesi CPM/Soft Flexing dalam status PAUSED");
        return;
      }
      const char *safetyFail = nullptr;
      if (!canRunMotorSafely(safetyFail)) {
        stopMotorWithReason(MOTOR_FAULT_STOP, safetyFail, true);
        therapyStatus = THERAPY_FAULT;
        therapyPhase  = PHASE_NONE;
        enqueueMqttAck("RESUME", "rejected", safetyFail);
        return;
      }
      unsigned long nowMs = millis();
      therapyStatus     = THERAPY_RUNNING;
      therapyLastTickMs = nowMs;
      activeMotorSpeedPct = therapySpeedPct;
      if (therapyPhase == PHASE_DWELL_FLEXION ||
          therapyPhase == PHASE_DWELL_EXTENSION ||
          therapyPhase == PHASE_SOFT_DWELL) {
        dwellStartMs      = nowMs;
        motorTargetActive = false;
      } else {
        if (therapyMode == THERAPY_MODE_CPM) {
          targetAngleDeg = (therapyPhase == PHASE_FLEXION) ? therapyMaxAngleDeg : therapyMinAngleDeg;
        } else if (!targetAngleAssigned || !isfinite(targetAngleDeg)) {
          targetAngleDeg = computeSoftFlexTargetForStage(softCompletedSteps);
        }
        targetAngleAssigned = true;
        motorTargetActive   = true;
        motorStartMs        = nowMs;
        driveMotorTowardTarget(targetAngleDeg - relativeAngle);
      }
      enqueueMqttAck("RESUME", "accepted", "Terapi dilanjutkan");
      enqueueStatusNotify("Terapi dilanjutkan (RUNNING)");
      break;
    }

    case CMD_STOP:
    default: {
      bool wasSession = (therapyStatus == THERAPY_RUNNING || therapyStatus == THERAPY_PAUSED);
      stopMotorWithReason(MOTOR_IDLE, "CMD STOP: Motor DRV8833 dihentikan", false);
      therapyStatus = wasSession ? THERAPY_STOPPED : THERAPY_IDLE;
      therapyPhase  = PHASE_NONE;
      enqueueMqttAck("STOP", "accepted", wasSession ? "Sesi terapi dihentikan (STOPPED)" : "Motor DRV8833 dihentikan (IDLE)");
      enqueueStatusNotify(wasSession ? "Sesi terapi dihentikan oleh operator (STOPPED)" : "Motor DRV8833 dihentikan (IDLE)");
      break;
    }
  }
}

// ============================================
// HTML PROFESSIONAL DASHBOARD (WEBSERVER LOKAL)
// ============================================
const char webpage[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="id">

<head>

<meta charset="UTF-8">

<meta name="viewport"
content="width=device-width, initial-scale=1.0">

<meta name="theme-color" content="#0b1220">

<title>CPM Monitor</title>

<style>

:root {
  --bg: #0b1220;
  --panel: #151f31;
  --panel2: #1d2a40;
  --border: #293951;
  --blue: #38bdf8;
  --green: #22c55e;
  --red: #ef4444;
  --text: #f1f5f9;
  --muted: #94a3b8;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  padding: 22px;
  background: var(--bg);
  color: var(--text);
  font-family: Arial, Helvetica, sans-serif;
}

.container {
  max-width: 1100px;
  margin: auto;
}

/* HEADER */

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 15px;
  margin-bottom: 25px;
}

.brand h1 {
  margin: 0;
  color: var(--blue);
  font-size: 27px;
  letter-spacing: 1px;
}

.brand p {
  color: var(--muted);
  font-size: 12px;
  letter-spacing: 2px;
  margin-top: 7px;
}

.connection {
  background: rgba(34,197,94,.12);
  border: 1px solid rgba(34,197,94,.3);
  color: var(--green);
  padding: 10px 15px;
  border-radius: 30px;
  font-size: 12px;
  font-weight: bold;
}

/* SECTION TITLE */

.section-title {
  margin: 25px 0 14px;
  font-size: 17px;
}

/* CARDS */

.status-grid {
  display: grid;
  grid-template-columns: repeat(3,1fr);
  gap: 15px;
}

.card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 15px;
  padding: 20px;
  margin-bottom: 15px;
}

.card-label {
  color: var(--muted);
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 1px;
}

.card-value {
  font-size: 18px;
  font-weight: bold;
  margin-top: 12px;
}

.green {
  color: var(--green);
}

.red {
  color: var(--red);
}

.blue {
  color: var(--blue);
}

/* MAIN ANGLE */

.main-card {
  text-align: center;
  padding: 28px 20px;
}

.angle {
  font-size: clamp(55px, 10vw, 85px);
  font-weight: bold;
  color: var(--blue);
  margin: 20px 0 5px;
  letter-spacing: -3px;
}

.angle-caption {
  color: var(--muted);
  font-size: 14px;
}

/* BUTTONS */

.control-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 25px;
}

button {
  border: none;
  border-radius: 10px;
  padding: 16px;
  font-size: 14px;
  font-weight: bold;
  cursor: pointer;
  color: white;
  transition: .2s;
}

button:active {
  transform: scale(.98);
}

.start {
  background: #16a34a;
}

.stop {
  background: #dc2626;
}

.calibrate {
  background: #2563eb;
}

/* CHART */

.chart-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.chart-header h3 {
  font-size: 16px;
}

.chart-info {
  font-size: 11px;
  color: var(--muted);
}

.chart-container {
  position: relative;
  height: 280px;
  width: 100%;
  margin-top: 15px;
}

canvas {
  width: 100%;
  height: 100%;
  display: block;
}

/* FOOTER */

.footer {
  border-top: 1px solid var(--border);
  margin-top: 25px;
  padding-top: 18px;
  text-align: center;
  color: var(--muted);
  font-size: 11px;
}

/* RESPONSIVE */

@media(max-width:650px) {

  body {
    padding: 13px;
  }

  .brand h1 {
    font-size: 22px;
  }

  .status-grid {
    grid-template-columns: repeat(2,1fr);
    gap: 9px;
  }

  .card {
    padding: 16px;
  }

  .control-grid {
    grid-template-columns: 1fr;
  }

  .chart-container {
    height: 230px;
  }

  .connection {
    font-size: 10px;
  }

}

</style>

</head>

<body>

<div class="container">

<!-- HEADER -->

<header class="header">

  <div class="brand">
    <h1>CPM MONITOR</h1>
    <p>MONITORING SYSTEM</p>
  </div>

  <div class="connection" id="connection">
    ● CONNECTED
  </div>

</header>

<!-- STATUS -->

<h3 class="section-title">
  SYSTEM STATUS
</h3>

<div class="status-grid">

  <div class="card">
    <div class="card-label">Monitoring</div>
    <div class="card-value" id="monitor">OFF</div>
  </div>

  <div class="card">
    <div class="card-label">AS5600 Sensor</div>
    <div class="card-value" id="sensor">-</div>
  </div>

  <div class="card">
    <div class="card-label">Magnet</div>
    <div class="card-value" id="magnet">-</div>
  </div>

</div>

<!-- MAIN ANGLE -->

<h3 class="section-title">
  ANGLE MEASUREMENT
</h3>

<div class="card main-card">

  <div class="card-label">
    CURRENT ANGLE
  </div>

  <div class="angle">
    <span id="angle">--</span>°
  </div>

  <div class="angle-caption">
    Real-Time Joint Angle (90°–180°)
  </div>

  <div class="control-grid">

    <button id="toggle"
    class="start"
    onclick="toggleMonitoring()">
      START MONITORING
    </button>

    <button class="calibrate"
    onclick="calibrateZero()">
      KALIBRASI 90°
    </button>

  </div>

</div>

<!-- CHART -->

<h3 class="section-title">
  ANGLE ANALYSIS
</h3>

<div class="card">

  <div class="chart-header">
    <h3>Real-Time Angle Graph</h3>
    <span class="chart-info" id="chartStatus">
      Waiting for data
    </span>
  </div>

  <div class="chart-container">
    <canvas id="chart"></canvas>
  </div>

  <div class="chart-info">
    Y Axis: Angle (Degrees) |
    X Axis: Time (Seconds)
  </div>

</div>

<!-- FOOTER -->

<div class="footer">

  CPM MONITOR<br><br>
  ESP32 Monitoring System<br>
  Local WiFi Connection

</div>

</div>

<script>

// =================================
// VARIABLES
// =================================

let values = [];

let lastTime = 0;

let monitoringState = false;
let magnetState = false;

const MAX_POINTS = 60;

let connectionLost = false;

// =================================
// UPDATE DASHBOARD
// =================================

async function updateDashboard() {

  try {

    const response = await fetch('/data', {
      cache: 'no-store'
    });

    if(!response.ok) {
      throw new Error('Server error');
    }

    const data = await response.json();

    document.getElementById('connection').innerText =
      '● CONNECTED';

    document.getElementById('connection').style.color =
      '#22c55e';

    document.getElementById('monitor').innerText =
      data.monitoring ? 'ACTIVE' : 'OFF';

    document.getElementById('monitor').className =
      data.monitoring ? 'card-value green' : 'card-value red';

    document.getElementById('sensor').innerText =
      data.sensor ? 'CONNECTED' : 'ERROR';

    document.getElementById('sensor').className =
      data.sensor ? 'card-value green' : 'card-value red';

    document.getElementById('magnet').innerText =
      data.magnet_status ? data.magnet_status : (data.magnet ? 'DETECTED' : 'NOT FOUND');

    document.getElementById('magnet').className =
      data.magnet ? 'card-value green' : 'card-value red';

    const hasValidAngle = Boolean(data.sensor && data.magnet && data.angle_valid !== false && data.angle !== null);

    document.getElementById('angle').innerText =
      hasValidAngle ? Number(data.angle).toFixed(1) : '--';

    const btn = document.getElementById('toggle');

    btn.innerText = data.monitoring
      ? 'STOP MONITORING'
      : 'START MONITORING';

    btn.className = data.monitoring
      ? 'stop'
      : 'start';

    // GRAPH DATA

    if(!data.monitoring || !hasValidAngle) {

      if(!data.monitoring || !magnetState) {
        values = [];
      }

    } else {

      values.push({
        time: Date.now(),
        angle: Number(data.angle)
      });

      if(values.length > MAX_POINTS) {
        values.shift();
      }

    }

    monitoringState = data.monitoring;
    magnetState = Boolean(data.magnet);

    document.getElementById('chartStatus').innerText =
      data.monitoring && hasValidAngle
      ? 'LIVE DATA'
      : 'WAITING FOR DATA';

    drawChart();

  }

  catch(error) {

    document.getElementById('connection').innerText =
      '● CONNECTION LOST';

    document.getElementById('connection').style.color =
      '#ef4444';

    document.getElementById('chartStatus').innerText =
      'No connection';

  }

}

// =================================
// MONITORING CONTROL
// =================================

async function toggleMonitoring() {

  try {

    await fetch('/toggle', {
      method: 'POST'
    });

    values = [];

    await updateDashboard();

  }

  catch(error) {
    alert('Gagal mengirim perintah ke ESP32');
  }

}

// =================================
// CALIBRATION
// =================================

async function calibrateZero() {

  try {

    const response = await fetch('/calibrate', {
      method: 'POST'
    });

    const result = await response.json();

    if(result.success) {

      values = [];

      alert('Kalibrasi berhasil! Posisi lurus sekarang 90.0°');

    } else {

      alert(
        'Kalibrasi gagal! Pastikan sensor AS5600 terhubung dan kondisi magnet OK.'
      );

    }

    updateDashboard();

  }

  catch(error) {
    alert('Koneksi ke ESP32 terputus');
  }

}

// =================================
// REAL-TIME CHART
// =================================

function drawChart() {

  const canvas = document.getElementById('chart');

  const ctx = canvas.getContext('2d');

  const width = canvas.clientWidth;
  const height = canvas.clientHeight;

  const ratio = window.devicePixelRatio || 1;

  canvas.width = width * ratio;
  canvas.height = height * ratio;

  ctx.setTransform(ratio,0,0,ratio,0,0);

  ctx.clearRect(0,0,width,height);

  const left = 42;
  const right = 12;
  const top = 15;
  const bottom = 28;

  const graphWidth = width-left-right;
  const graphHeight = height-top-bottom;

  // GRID

  ctx.font = '11px Arial';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#94a3b8';
  ctx.strokeStyle = '#293951';
  ctx.lineWidth = 1;

  for(let i=0;i<=4;i++) {

    const y = top + graphHeight*i/4;

    const angle = 180 - i*22.5;

    ctx.beginPath();
    ctx.moveTo(left,y);
    ctx.lineTo(width-right,y);
    ctx.stroke();

    ctx.fillText(
      angle.toFixed(1)+'°',
      left-7,
      y+4
    );

  }

  // X AXIS

  ctx.textAlign = 'center';

  for(let i=0;i<=4;i++) {

    const x = left + graphWidth*i/4;

    ctx.fillText(
      (i*15)+'s',
      x,
      height-8
    );

  }

  if(values.length < 2) {

    ctx.textAlign = 'center';
    ctx.fillStyle = '#94a3b8';

    ctx.fillText(
      'Waiting for angle data...',
      width/2,
      height/2
    );

    return;
  }

  // ANGLE LINE
  // Display range 90 to 180 degrees

  ctx.beginPath();

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  values.forEach((point,index) => {

    const x = left +
      index*graphWidth/(MAX_POINTS-1);

    const angle = Math.max(
      90,
      Math.min(180,point.angle)
    );

    const y = top +
      graphHeight*(1-(angle-90)/90);

    if(index === 0) {
      ctx.moveTo(x,y);
    } else {
      ctx.lineTo(x,y);
    }

  });

  ctx.stroke();

  // LAST DATA POINT

  const last = values[values.length-1];

  const lastX = left +
    (values.length-1)*graphWidth/(MAX_POINTS-1);

  const lastAngle = Math.max(
    90,
    Math.min(180,last.angle)
  );

  const lastY = top +
    graphHeight*(1-(lastAngle-90)/90);

  ctx.beginPath();
  ctx.arc(lastX,lastY,4,0,Math.PI*2);
  ctx.fillStyle = '#38bdf8';
  ctx.fill();

}

// =================================
// AUTO UPDATE
// =================================

setInterval(updateDashboard,300);

window.addEventListener('resize',drawChart);

updateDashboard();

</script>

</body>
</html>
)rawliteral";

// ============================================
// SHARED DUAL-CORE SNAPSHOT & PARSER PERINTAH
// ============================================
void syncSharedSnapshot() {
  SharedDeviceSnapshot snap;
  memset(&snap, 0, sizeof(snap));

  bool magnetUsableNow = isMagnetUsable();
  TherapyStatus effTherapy = resolveEffectiveTherapyStatus();

  snap.monitoring              = monitoring;
  snap.sensorConnected         = sensorConnected;
  snap.magnetDetected          = magnetDetected;
  snap.magnetTooWeak           = magnetTooWeak;
  snap.magnetTooStrong         = magnetTooStrong;
  snap.magnetUsable            = magnetUsableNow;
  snap.angleInitialized        = angleInitialized;
  snap.angleValid              = angleValid;
  snap.zeroReferenceValid      = zeroReferenceValid;
  snap.relativeAngle           = relativeAngle;
  snap.motorActive             = motorTargetActive;
  snap.motorState              = motorState;
  snap.targetAngleAssigned     = targetAngleAssigned;
  snap.targetAngleDeg          = targetAngleDeg;
  snap.monitoringDurationSec   = getMonitoringDurationSec();
  snap.therapyMode             = therapyMode;
  snap.therapyStatus           = effTherapy;
  snap.therapyPhase            = therapyPhase;
  snap.therapyMinAngle         = therapyMinAngleDeg;
  snap.therapyMaxAngle         = therapyMaxAngleDeg;
  snap.therapyCompletedCycles  = therapyCompletedCycles;
  snap.therapyTargetCycles     = therapyTargetCycles;
  snap.therapySpeedPct         = therapySpeedPct;
  snap.therapyFlexPauseSec     = therapyFlexPauseSec;
  snap.therapyExtPauseSec      = therapyExtPauseSec;
  snap.therapyDurationLimitSec = therapyDurationLimitSec;
  snap.therapyElapsedSec       = getTherapyElapsedSec();
  snap.therapyRemainingSec     = getTherapyRemainingSec();
  snap.hasTimerLimit           = (therapyDurationLimitSec > 0);
  snap.softStartAngle          = softStartAngleDeg;
  snap.softEndAngle            = softEndAngleDeg;
  snap.softStepDeg             = softStepDeg;
  snap.softPauseSec            = softPauseSec;
  snap.softCompletedSteps      = softCompletedSteps;
  snap.softTotalSteps          = softTotalSteps;

  strncpy(snap.deviceStatus, getDeviceStatusStr(), sizeof(snap.deviceStatus) - 1);
  strncpy(snap.sensorStatus, getSensorStatusStr(), sizeof(snap.sensorStatus) - 1);
  strncpy(snap.magnetStatus, getMagnetStatusStr(), sizeof(snap.magnetStatus) - 1);

  portENTER_CRITICAL(&snapshotMux);
  sharedSnapshot = snap;
  portEXIT_CRITICAL(&snapshotMux);
}

void readDeviceSnapshot(SharedDeviceSnapshot &out) {
  portENTER_CRITICAL(&snapshotMux);
  out = sharedSnapshot;
  portEXIT_CRITICAL(&snapshotMux);
}

bool extractStrictInt(JsonVariantConst v, long &outVal) {
  if (v.isNull() || v.is<bool>()) {
    return false;
  }
  if (v.is<long>()) {
    outVal = v.as<long>();
    return true;
  }
  if (v.is<double>()) {
    double d = v.as<double>();
    if (isfinite(d) && floor(d) == d && d >= -100000.0 && d <= 100000.0) {
      outVal = (long)d;
      return true;
    }
  }
  return false;
}

bool parseOptionalBoundedInt(
  JsonObjectConst obj,
  const char *key,
  long minVal,
  long maxVal,
  long defaultVal,
  long &outVal,
  String &errMsg
) {
  JsonVariantConst v = obj[key];
  if (v.isNull()) {
    outVal = defaultVal;
    return true;
  }
  if (!extractStrictInt(v, outVal) || outVal < minVal || outVal > maxVal) {
    errMsg = String("Parameter '") + key + "' harus bilangan bulat " + String(minVal) + "-" + String(maxVal);
    return false;
  }
  return true;
}

bool parseTherapyCommandJson(
  const char *payload,
  size_t length,
  TherapyCommandMsg &outCmd,
  String &outCmdName,
  String &outAckStatus,
  String &outErrMsg
) {
  memset(&outCmd, 0, sizeof(outCmd));
  outCmdName = "UNKNOWN";
  outAckStatus = "error";
  outErrMsg = "Format JSON perintah tidak valid";

  if (payload == nullptr || length == 0 || length >= MQTT_BUFFER_SIZE) {
    outErrMsg = "Panjang payload perintah tidak valid";
    return false;
  }

  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, payload, length);
  if (err || !doc.is<JsonObject>()) {
    Serial.print("Command JSON rusak: ");
    Serial.println(err ? err.c_str() : "bukan objek JSON");
    return false;
  }

  JsonObjectConst root = doc.as<JsonObjectConst>();
  JsonVariantConst cmdVar = root["command"];
  if (!cmdVar.is<const char *>()) {
    outAckStatus = "rejected";
    outErrMsg = "Field 'command' wajib berupa string";
    return false;
  }

  String cmd = cmdVar.as<const char *>();
  cmd.trim();
  cmd.toUpperCase();
  outCmdName = cmd.length() > 0 ? cmd : "UNKNOWN";

  if (cmd == "STOP") {
    outCmd.kind = CMD_STOP;
    return true;
  }

  if (cmd == "PAUSE") {
    outCmd.kind = CMD_PAUSE;
    return true;
  }

  if (cmd == "RESUME") {
    outCmd.kind = CMD_RESUME;
    return true;
  }

  if (cmd == "RESET_POSITION") {
    outCmd.kind = CMD_RESET_POSITION;
    return true;
  }

  if (cmd == "START") {
    String modeStr = "manual";
    if (!root["mode"].isNull()) {
      if (!root["mode"].is<const char *>()) {
        outAckStatus = "rejected";
        outErrMsg = "Field 'mode' harus berupa string ('cpm' atau 'manual')";
        return false;
      }
      modeStr = root["mode"].as<const char *>();
      modeStr.trim();
      modeStr.toLowerCase();
    }

    long speedPct = MOTOR_SPEED_DEFAULT;
    String boundErr;
    if (!parseOptionalBoundedInt(root, "speed_pct", MOTOR_SPEED_MIN_PCT, MOTOR_SPEED_MAX_PCT, MOTOR_SPEED_DEFAULT, speedPct, boundErr)) {
      outAckStatus = "rejected";
      outErrMsg = boundErr;
      return false;
    }

    if (modeStr == "cpm") {
      long minAngle = 0;
      long maxAngle = 0;
      long cycles = 0;
      long flexPauseSec = 0;
      long extPauseSec = 0;
      long durationSec = 0;

      if (!extractStrictInt(root["min_angle"], minAngle) ||
          minAngle < (long)MIN_ANGLE || minAngle > (long)MAX_ANGLE) {
        outAckStatus = "rejected";
        outErrMsg = "Mode CPM wajib memiliki 'min_angle' bulat 90-180 derajat";
        return false;
      }
      if (!extractStrictInt(root["max_angle"], maxAngle) ||
          maxAngle < (long)MIN_ANGLE || maxAngle > (long)MAX_ANGLE) {
        outAckStatus = "rejected";
        outErrMsg = "Mode CPM wajib memiliki 'max_angle' bulat 90-180 derajat";
        return false;
      }
      if (minAngle >= maxAngle) {
        outAckStatus = "rejected";
        outErrMsg = "Sudut minimum ROM harus lebih kecil dari sudut maksimum";
        return false;
      }
      if (!extractStrictInt(root["cycles"], cycles) || cycles < 1 || cycles > CPM_MAX_CYCLES) {
        outAckStatus = "rejected";
        outErrMsg = "Parameter 'cycles' wajib bilangan bulat 1-500";
        return false;
      }
      if (!parseOptionalBoundedInt(root, "flexion_pause_sec", 0, CPM_MAX_PAUSE_SEC, 0, flexPauseSec, boundErr) ||
          !parseOptionalBoundedInt(root, "extension_pause_sec", 0, CPM_MAX_PAUSE_SEC, 0, extPauseSec, boundErr) ||
          !parseOptionalBoundedInt(root, "duration_sec", 0, CPM_MAX_DURATION_SEC, 0, durationSec, boundErr)) {
        outAckStatus = "rejected";
        outErrMsg = boundErr;
        return false;
      }

      outCmd.kind         = CMD_START_CPM;
      outCmd.minAngle     = (int16_t)minAngle;
      outCmd.maxAngle     = (int16_t)maxAngle;
      outCmd.targetCycles = (uint16_t)cycles;
      outCmd.speedPct     = (uint8_t)speedPct;
      outCmd.flexPauseSec = (uint16_t)flexPauseSec;
      outCmd.extPauseSec  = (uint16_t)extPauseSec;
      outCmd.durationSec  = (uint16_t)durationSec;
      return true;
    }

    if (modeStr == "soft_flex") {
      long startAngle = 0;
      long endAngle = 0;
      long stepAngle = 0;
      long pauseSec = 0;

      if (!extractStrictInt(root["start_angle"], startAngle) ||
          startAngle < (long)MIN_ANGLE || startAngle > (long)MAX_ANGLE) {
        outAckStatus = "rejected";
        outErrMsg = "Mode Soft Flexing wajib memiliki 'start_angle' bulat 90-180 derajat";
        return false;
      }
      if (!extractStrictInt(root["end_angle"], endAngle) ||
          endAngle < (long)MIN_ANGLE || endAngle > (long)MAX_ANGLE) {
        outAckStatus = "rejected";
        outErrMsg = "Mode Soft Flexing wajib memiliki 'end_angle' bulat 90-180 derajat";
        return false;
      }
      if (startAngle == endAngle) {
        outAckStatus = "rejected";
        outErrMsg = "start_angle dan end_angle Soft Flexing tidak boleh sama";
        return false;
      }
      if (!extractStrictInt(root["step_angle"], stepAngle) || stepAngle < 1 || stepAngle > SOFT_FLEX_MAX_STEP_DEG) {
        outAckStatus = "rejected";
        outErrMsg = "Parameter 'step_angle' wajib bilangan bulat 1-90 derajat";
        return false;
      }
      if (!parseOptionalBoundedInt(root, "pause_sec", 0, SOFT_FLEX_MAX_PAUSE_SEC, 0, pauseSec, boundErr)) {
        outAckStatus = "rejected";
        outErrMsg = boundErr;
        return false;
      }

      outCmd.kind      = CMD_START_SOFT_FLEX;
      outCmd.minAngle  = (int16_t)startAngle;
      outCmd.maxAngle  = (int16_t)endAngle;
      outCmd.stepAngle = (int16_t)stepAngle;
      outCmd.pauseSec  = (uint16_t)pauseSec;
      outCmd.speedPct  = (uint8_t)speedPct;
      return true;
    }

    if (modeStr == "manual") {
      long targetAngle = 0;
      if (!extractStrictInt(root["target_angle"], targetAngle) ||
          targetAngle < (long)MIN_ANGLE || targetAngle > (long)MAX_ANGLE) {
        outAckStatus = "rejected";
        outErrMsg = "Mode manual wajib memiliki 'target_angle' bilangan bulat 90-180 derajat";
        return false;
      }
      outCmd.kind        = CMD_START_MANUAL;
      outCmd.targetAngle = (int16_t)targetAngle;
      outCmd.speedPct    = (uint8_t)speedPct;
      return true;
    }

    outAckStatus = "rejected";
    outErrMsg = "Mode START tidak dikenal (gunakan 'cpm', 'soft_flex', atau 'manual')";
    return false;
  }

  outAckStatus = "rejected";
  outErrMsg = "Perintah tidak dikenal (gunakan START, PAUSE, RESUME, STOP, atau RESET_POSITION)";
  return false;
}

// ============================================
// WEB SERVER ROUTES
// ============================================
void handleRoot() {
  server.sendHeader("Cache-Control", "no-store");
  server.send_P(200, "text/html; charset=UTF-8", webpage);
}

void handleData() {
  bool magnetUsable = isMagnetUsable();
  bool validReading = magnetUsable && angleValid && isfinite(relativeAngle);
  TherapyStatus effTherapy = resolveEffectiveTherapyStatus();

  JsonDocument doc;
  if (validReading) {
    doc["angle"] = serialized(String(relativeAngle, 2));
  } else {
    doc["angle"] = nullptr;
  }
  doc["angle_valid"]         = validReading;
  doc["raw_angle"]           = validReading ? currentRaw : -1;
  doc["calibrated"]          = zeroReferenceValid;
  doc["zero_raw"]            = zeroReferenceValid ? zeroRawRef : -1;
  doc["monitoring"]          = monitoring;
  doc["sensor"]              = sensorConnected;
  doc["magnet"]              = magnetUsable;
  doc["magnet_detected"]     = magnetDetected;
  doc["magnet_healthy"]      = magnetHealthy;
  doc["magnet_status"]       = getMagnetStatusStr();
  doc["magnet_too_weak"]     = magnetTooWeak;
  doc["magnet_too_strong"]   = magnetTooStrong;
  doc["sensor_status"]       = getSensorStatusStr();
  doc["device_status"]       = getDeviceStatusStr();
  doc["motor_active"]        = motorTargetActive;
  doc["motor_state"]         = getMotorStateStr();
  setJsonTargetAngle(doc);
  doc["duration"]            = getMonitoringDurationSec();
  doc["therapy_mode"]        = getTherapyModeStrFor(therapyMode);
  doc["therapy_status"]      = getTherapyStatusStrFor(effTherapy);
  doc["direction"]           = getTherapyPhaseDirectionStrFor(effTherapy, therapyPhase, relativeAngle, targetAngleDeg);
  doc["min_angle"]           = (int)roundf(therapyMinAngleDeg);
  doc["max_angle"]           = (int)roundf(therapyMaxAngleDeg);
  doc["completed_cycles"]    = therapyCompletedCycles;
  doc["target_cycles"]       = (therapyMode == THERAPY_MODE_CPM) ? therapyTargetCycles : 0;
  doc["start_angle"]         = softStartAngleDeg;
  doc["end_angle"]           = softEndAngleDeg;
  doc["step_angle"]          = softStepDeg;
  doc["pause_sec"]           = softPauseSec;
  doc["completed_steps"]     = softCompletedSteps;
  doc["total_steps"]         = (therapyMode == THERAPY_MODE_SOFT_FLEX) ? softTotalSteps : 0;
  doc["speed_pct"]           = therapySpeedPct;
  doc["flexion_pause_sec"]   = therapyFlexPauseSec;
  doc["extension_pause_sec"] = therapyExtPauseSec;
  doc["duration_limit_sec"]  = therapyDurationLimitSec;
  doc["elapsed_sec"]         = getTherapyElapsedSec();
  doc["remaining_sec"]       = getTherapyRemainingSec();
  doc["mqtt_connected"]      = netMqttConnected;
  doc["sta_connected"]       = netStaConnected;

  String json;
  serializeJson(doc, json);

  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "application/json", json);
}

void handleToggle() {
  setMonitoring(!monitoring);
  server.send(200, "text/plain", "OK");
}

void handleCalibrate() {
  bool success = calibrateAt90();
  JsonDocument doc;
  doc["success"]   = success;
  doc["ref_angle"] = MIN_ANGLE;
  doc["zero_raw"]  = success ? zeroRawRef : -1;

  String json;
  serializeJson(doc, json);

  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "application/json", json);
}

void handleCommandHttp() {
  String body = server.arg("plain");
  TherapyCommandMsg cmdMsg;
  String cmdName;
  String ackStatus;
  String errMsg;

  JsonDocument resp;
  if (!parseTherapyCommandJson(body.c_str(), body.length(), cmdMsg, cmdName, ackStatus, errMsg)) {
    resp["command"]        = cmdName;
    resp["status"]         = ackStatus;
    resp["therapy_status"] = getTherapyStatusStr();
    resp["motor_state"]    = getMotorStateStr();
    resp["message"]        = errMsg;
    String json;
    serializeJson(resp, json);
    server.sendHeader("Cache-Control", "no-store");
    server.send(400, "application/json", json);
    return;
  }

  executeTherapyCommand(cmdMsg);
  syncSharedSnapshot();

  TherapyStatus eff = resolveEffectiveTherapyStatus();
  bool acceptedNow = (cmdMsg.kind == CMD_STOP) ||
                     (cmdMsg.kind == CMD_PAUSE && eff == THERAPY_PAUSED) ||
                     (cmdMsg.kind == CMD_RESET_POSITION &&
                      (eff == THERAPY_RUNNING || eff == THERAPY_READY || motorState == MOTOR_TARGET_REACHED)) ||
                     ((cmdMsg.kind == CMD_START_CPM || cmdMsg.kind == CMD_START_MANUAL || cmdMsg.kind == CMD_START_SOFT_FLEX || cmdMsg.kind == CMD_RESUME) &&
                      (eff == THERAPY_RUNNING || motorState == MOTOR_TARGET_REACHED));

  resp["command"]        = cmdName;
  resp["status"]         = acceptedNow ? "accepted" : "rejected";
  resp["therapy_status"] = getTherapyStatusStrFor(eff);
  resp["motor_state"]    = getMotorStateStr();
  setJsonTargetAngle(resp);
  resp["message"]        = acceptedNow ? "Perintah diterima melalui HTTP lokal" : "Perintah ditolak oleh guard keselamatan ESP32";

  String json;
  serializeJson(resp, json);
  server.sendHeader("Cache-Control", "no-store");
  server.send(acceptedNow ? 200 : 409, "application/json", json);
}

void setupWebServer() {
  server.on("/", HTTP_GET, handleRoot);
  server.on("/data", HTTP_GET, handleData);
  server.on("/toggle", HTTP_POST, handleToggle);
  server.on("/calibrate", HTTP_POST, handleCalibrate);
  server.on("/command", HTTP_POST, handleCommandHttp);
  server.begin();
  Serial.println("WEB SERVER READY (port 80)");
}

// ============================================
// WIFI (AP + STA) & NTP NON-BLOCKING
// ============================================
const char *getWifiDisconnectReasonStr(uint8_t reason) {
  switch (reason) {
    case 2:   return "AUTH_EXPIRE";
    case 3:   return "AUTH_LEAVE";
    case 4:   return "ASSOC_EXPIRE";
    case 8:   return "ASSOC_LEAVE";
    case 15:  return "4WAY_HANDSHAKE_TIMEOUT";
    case 23:  return "802_1X_AUTH_FAILED";
    case 200: return "BEACON_TIMEOUT";
    case 201: return "NO_AP_FOUND";
    case 202: return "AUTH_FAIL";
    case 203: return "ASSOC_FAIL";
    case 204: return "HANDSHAKE_TIMEOUT";
    case 205: return "CONNECTION_FAIL";
    default:  return "OTHER";
  }
}

void onWiFiEvent(arduino_event_id_t event, arduino_event_info_t info) {
  switch (event) {
    case ARDUINO_EVENT_WIFI_STA_CONNECTED:
      if (wifiStaState != WIFI_STA_STATE_GOT_IP) {
        wifiStaState = WIFI_STA_STATE_CONNECTED_WAIT_IP;
      }
      wifiEvtConnected = true;
      break;

    case ARDUINO_EVENT_WIFI_STA_GOT_IP:
      wifiStaState    = WIFI_STA_STATE_GOT_IP;
      staWasConnected = true;
      wifiEvtGotIp    = true;
      break;

    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED:
      wifiLastDisconnectReason = info.wifi_sta_disconnected.reason;
      wifiLastFailMs           = millis();
      wifiStaState             = WIFI_STA_STATE_FAILED;
      staWasConnected          = false;
      wifiEvtDisconnected      = true;
      break;

    default:
      break;
  }
}

void setupWiFi() {
  WiFi.mode(WIFI_AP_STA);
  // Nonaktifkan auto-reconnect internal agar retry STA dikendalikan penuh secara
  // deterministik oleh state machine & tidak bertabrakan saat STA masih CONNECTING.
  WiFi.setAutoReconnect(false);
  WiFi.onEvent(onWiFiEvent);

  const char *apSsid = (WIFI_AP_SSID != nullptr && WIFI_AP_SSID[0] != '\0')
    ? WIFI_AP_SSID
    : "CPM Monitor";

  bool apOk = false;
  if (WIFI_AP_PASSWORD == nullptr || WIFI_AP_PASSWORD[0] == '\0') {
    apOk = WiFi.softAP(apSsid);
  } else if (strlen(WIFI_AP_PASSWORD) < 8) {
    Serial.println("PERINGATAN: Password SoftAP < 8 karakter, mengaktifkan AP terbuka fallback.");
    apOk = WiFi.softAP(apSsid);
  } else {
    apOk = WiFi.softAP(apSsid, WIFI_AP_PASSWORD);
  }

  Serial.println();
  Serial.println("=== KNEE-CPM MONITOR ESP32 ===");
  Serial.print("AP Mode   : ");
  Serial.println(apOk ? "AKTIF" : "GAGAL");
  Serial.print("AP SSID   : ");
  Serial.println(apSsid);
  Serial.print("AP IP     : ");
  Serial.println(WiFi.softAPIP());

  staConfigured = isConfiguredText(WIFI_STA_SSID);
  if (staConfigured) {
    Serial.print("STA Target: ");
    Serial.println(WIFI_STA_SSID);
    wifiStaState      = WIFI_STA_STATE_CONNECTING;
    lastWifiAttemptMs = millis();
    WiFi.begin(WIFI_STA_SSID, WIFI_STA_PASSWORD);
  } else {
    wifiStaState          = WIFI_STA_STATE_IDLE;
    staWarnedUnconfigured = true;
    Serial.println("STA WiFi  : Belum dikonfigurasi di secrets.h (hanya mode AP lokal)");
  }
}

void handleWiFiTask() {
  if (!staConfigured) {
    return;
  }

  // Cetak event koneksi WiFi di konteks main loop agar aman & tidak bertabrakan UART
  if (wifiEvtDisconnected) {
    wifiEvtDisconnected = false;
    uint8_t reason = wifiLastDisconnectReason;
    Serial.print("STA Event : STA_DISCONNECTED | reason=");
    Serial.print(reason);
    Serial.print(" (");
    Serial.print(getWifiDisconnectReasonStr(reason));
    Serial.println(")");
  }

  if (wifiEvtConnected) {
    wifiEvtConnected = false;
    Serial.println("STA Event : STA_CONNECTED (menunggu IP DHCP...)");
  }

  if (wifiEvtGotIp) {
    wifiEvtGotIp = false;
    Serial.print("STA Event : STA_GOT_IP | IP lokal: ");
    Serial.println(WiFi.localIP());
  }

  if (isMotorMotionActive()) {
    return;
  }

  if (WiFi.status() == WL_CONNECTED) {
    wifiStaState    = WIFI_STA_STATE_GOT_IP;
    staWasConnected = true;
    return;
  }

  unsigned long nowMs = millis();

  // Jangan panggil reconnect saat proses koneksi/DHCP masih berlangsung
  if (wifiStaState == WIFI_STA_STATE_CONNECTING ||
      wifiStaState == WIFI_STA_STATE_CONNECTED_WAIT_IP) {
    if (nowMs - lastWifiAttemptMs < WIFI_CONNECT_TIMEOUT_MS) {
      return;
    }

    Serial.println("STA WiFi  : Timeout koneksi/DHCP; membatalkan percobaan saat ini...");
    WiFi.disconnect(false, false);
    wifiStaState    = WIFI_STA_STATE_FAILED;
    wifiLastFailMs  = nowMs;
    staWasConnected = false;
    return;
  }

  // Fallback jika status turun dari GOT_IP sebelum event disconnect diproses
  if (wifiStaState == WIFI_STA_STATE_GOT_IP) {
    wifiStaState    = WIFI_STA_STATE_FAILED;
    wifiLastFailMs  = nowMs;
    staWasConnected = false;
    return;
  }

  // Retry hanya setelah state FAILED/IDLE dan melewati jeda cooldown
  if (nowMs - wifiLastFailMs >= WIFI_RECONNECT_INTERVAL_MS) {
    wifiStaState      = WIFI_STA_STATE_CONNECTING;
    lastWifiAttemptMs = nowMs;
    Serial.println("STA WiFi  : Menghubungkan ulang ke router...");
    if (!WiFi.reconnect()) {
      wifiStaState   = WIFI_STA_STATE_FAILED;
      wifiLastFailMs = nowMs;
      Serial.println("STA WiFi  : Gagal memulai reconnect, menunggu interval berikutnya.");
    }
  }
}

void handleNtpTask() {
  if (!staConfigured || WiFi.status() != WL_CONNECTED) {
    return;
  }

  time_t nowEpoch = time(nullptr);
  if (nowEpoch >= MIN_VALID_EPOCH) {
    if (!ntpSynced) {
      ntpSynced = true;
      Serial.println("NTP tersinkron. Koneksi MQTT TLS siap dilakukan.");
    }
    return;
  }

  if (isMotorMotionActive()) {
    return;
  }

  if (!ntpStarted || millis() - lastNtpAttemptMs >= NTP_RETRY_INTERVAL_MS) {
    ntpStarted       = true;
    lastNtpAttemptMs = millis();
    configTime(GMT_OFFSET_SEC, DAYLIGHT_OFFSET_SEC, "pool.ntp.org", "time.nist.gov", "time.google.com");
    Serial.println("Meminta sinkronisasi waktu NTP untuk validasi sertifikat TLS...");
  }
}

// ============================================
// MQTT PUBLISH & VALIDASI COMMAND/ACK (CORE 0)
// ============================================
bool publishJsonDocument(const char *topic, JsonDocument &doc, bool retained) {
  if (!mqttClient.connected()) {
    return false;
  }

  char payloadBuf[MQTT_BUFFER_SIZE];
  size_t len = serializeJson(doc, payloadBuf, sizeof(payloadBuf));
  if (len == 0 || len >= sizeof(payloadBuf)) {
    Serial.println("MQTT ERROR: Ukuran payload JSON melebihi buffer");
    return false;
  }

  return mqttClient.publish(topic, (const uint8_t *)payloadBuf, (unsigned int)len, retained);
}

void setJsonTargetAngleFromSnapshot(JsonDocument &doc, const SharedDeviceSnapshot &snap) {
  if (snap.targetAngleAssigned && isfinite(snap.targetAngleDeg)) {
    doc["target_angle"] = roundf(snap.targetAngleDeg * 10.0f) / 10.0f;
  } else {
    doc["target_angle"] = nullptr;
  }
}

void publishMqttStatusFromSnapshot(const SharedDeviceSnapshot &snap, const char *message) {
  if (!mqttClient.connected()) {
    return;
  }

  JsonDocument doc;
  doc["device_status"]       = snap.deviceStatus;
  doc["sensor_status"]       = snap.sensorStatus;
  doc["magnet_status"]       = snap.magnetStatus;
  doc["sensor_connected"]    = snap.sensorConnected;
  doc["magnet_detected"]     = snap.magnetDetected;
  doc["magnet_too_weak"]     = snap.magnetTooWeak;
  doc["magnet_too_strong"]   = snap.magnetTooStrong;
  doc["calibrated"]          = snap.zeroReferenceValid;
  doc["angle_valid"]         = (snap.magnetUsable && snap.angleValid);
  doc["monitoring"]          = snap.monitoring;
  doc["motor_state"]         = getMotorStateStrFor(snap.motorState);
  setJsonTargetAngleFromSnapshot(doc, snap);
  doc["therapy_mode"]        = getTherapyModeStrFor(snap.therapyMode);
  doc["therapy_status"]      = getTherapyStatusStrFor(snap.therapyStatus);
  doc["direction"]           = getTherapyPhaseDirectionStrFor(snap.therapyStatus, snap.therapyPhase, snap.relativeAngle, snap.targetAngleDeg);
  doc["min_angle"]           = (int)roundf(snap.therapyMinAngle);
  doc["max_angle"]           = (int)roundf(snap.therapyMaxAngle);
  doc["completed_cycles"]    = snap.therapyCompletedCycles;
  doc["target_cycles"]       = (snap.therapyMode == THERAPY_MODE_CPM) ? snap.therapyTargetCycles : 0;
  doc["start_angle"]         = snap.softStartAngle;
  doc["end_angle"]           = snap.softEndAngle;
  doc["step_angle"]          = snap.softStepDeg;
  doc["pause_sec"]           = snap.softPauseSec;
  doc["completed_steps"]     = snap.softCompletedSteps;
  doc["total_steps"]         = (snap.therapyMode == THERAPY_MODE_SOFT_FLEX) ? snap.softTotalSteps : 0;
  doc["speed_pct"]           = snap.therapySpeedPct;
  doc["flexion_pause_sec"]   = snap.therapyFlexPauseSec;
  doc["extension_pause_sec"] = snap.therapyExtPauseSec;
  doc["elapsed_sec"]         = snap.therapyElapsedSec;
  doc["remaining_sec"]       = snap.therapyRemainingSec;
  doc["message"]             = (message != nullptr && message[0] != '\0') ? message : "Status perangkat diperbarui";

  if (publishJsonDocument(TOPIC_STATUS, doc, true)) {
    statusSnapshotValid  = true;
    lastPubSensorOk      = snap.sensorConnected;
    lastPubMagnetOk      = snap.magnetUsable;
    lastPubMagnetWeak    = snap.magnetTooWeak;
    lastPubMagnetStrong  = snap.magnetTooStrong;
    lastPubMonitoring    = snap.monitoring;
    lastPubMotorState    = snap.motorState;
    lastPubTherapyStatus = snap.therapyStatus;
    lastPubTherapyPhase  = snap.therapyPhase;
    lastPubCycles        = snap.therapyCompletedCycles;
    lastPubDeviceStatus  = snap.deviceStatus;
    lastStatusPubMs      = millis();
  }
}

void publishMqttTelemetryFromSnapshot(const SharedDeviceSnapshot &snap) {
  // Dual-core FreeRTOS memungkinkan telemetry 4 Hz tetap aktif selama motor bergerak,
  // dan berhenti hanya bila I2C gagal, MD=0, MH=1, monitoring OFF, atau sudut invalid.
  if (!mqttClient.connected() ||
      !snap.monitoring ||
      !snap.magnetUsable ||
      !snap.angleInitialized ||
      !snap.angleValid ||
      !isfinite(snap.relativeAngle)) {
    return;
  }

  // Kirim sudut relatif apa adanya tanpa clamp agar kesalahan arah/kalibrasi langsung terlihat di HMI.
  float txAngle = roundf(snap.relativeAngle * 10.0f) / 10.0f;

  JsonDocument doc;
  doc["angle"]            = txAngle;
  doc["angle_valid"]      = true;
  doc["calibrated"]       = snap.zeroReferenceValid;
  doc["monitoring"]       = snap.monitoring;
  doc["motor_state"]      = getMotorStateStrFor(snap.motorState);
  setJsonTargetAngleFromSnapshot(doc, snap);
  doc["device_status"]    = snap.deviceStatus;
  doc["sensor_status"]    = snap.sensorStatus;
  doc["magnet_status"]    = snap.magnetStatus;
  doc["magnet_too_weak"]  = snap.magnetTooWeak;
  doc["duration"]         = snap.monitoringDurationSec;
  doc["therapy_mode"]     = getTherapyModeStrFor(snap.therapyMode);
  doc["therapy_status"]   = getTherapyStatusStrFor(snap.therapyStatus);
  doc["direction"]        = getTherapyPhaseDirectionStrFor(snap.therapyStatus, snap.therapyPhase, snap.relativeAngle, snap.targetAngleDeg);
  doc["min_angle"]        = (int)roundf(snap.therapyMinAngle);
  doc["max_angle"]        = (int)roundf(snap.therapyMaxAngle);
  doc["completed_cycles"] = snap.therapyCompletedCycles;
  doc["target_cycles"]    = (snap.therapyMode == THERAPY_MODE_CPM) ? snap.therapyTargetCycles : 0;
  doc["start_angle"]      = snap.softStartAngle;
  doc["end_angle"]        = snap.softEndAngle;
  doc["step_angle"]       = snap.softStepDeg;
  doc["pause_sec"]        = snap.softPauseSec;
  doc["completed_steps"]  = snap.softCompletedSteps;
  doc["total_steps"]      = (snap.therapyMode == THERAPY_MODE_SOFT_FLEX) ? snap.softTotalSteps : 0;
  doc["speed_pct"]        = snap.therapySpeedPct;
  doc["elapsed_sec"]      = snap.therapyElapsedSec;
  doc["remaining_sec"]    = snap.therapyRemainingSec;

  publishJsonDocument(TOPIC_TELEMETRY, doc, false);
}

void publishAckFromMsg(const AckQueueMsg &ack) {
  if (!mqttClient.connected()) {
    return;
  }

  JsonDocument doc;
  doc["command"]        = ack.command;
  doc["status"]         = ack.status;
  doc["motor_state"]    = ack.motorState;
  doc["therapy_status"] = ack.therapyStatus;
  if (ack.hasTargetAngle && isfinite(ack.targetAngle)) {
    doc["target_angle"] = roundf(ack.targetAngle * 10.0f) / 10.0f;
  } else {
    doc["target_angle"] = nullptr;
  }
  doc["message"]        = ack.message;

  publishJsonDocument(TOPIC_ACK, doc, false);
}

void publishMqttAckImmediate(const char *commandName, const char *ackStatus, const char *message) {
  SharedDeviceSnapshot snap;
  readDeviceSnapshot(snap);

  AckQueueMsg ack;
  memset(&ack, 0, sizeof(ack));
  strncpy(ack.command, (commandName != nullptr && commandName[0] != '\0') ? commandName : "UNKNOWN", sizeof(ack.command) - 1);
  strncpy(ack.status, (ackStatus != nullptr) ? ackStatus : "error", sizeof(ack.status) - 1);
  strncpy(ack.motorState, getMotorStateStrFor(snap.motorState), sizeof(ack.motorState) - 1);
  strncpy(ack.therapyStatus, getTherapyStatusStrFor(snap.therapyStatus), sizeof(ack.therapyStatus) - 1);
  ack.hasTargetAngle = snap.targetAngleAssigned && isfinite(snap.targetAngleDeg);
  ack.targetAngle    = snap.targetAngleDeg;
  if (message != nullptr) {
    strncpy(ack.message, message, sizeof(ack.message) - 1);
  }
  publishAckFromMsg(ack);
}

void onMqttMessage(char *topic, byte *payload, unsigned int length) {
  if (topic == nullptr || strcmp(topic, TOPIC_COMMAND) != 0) {
    return;
  }

  TherapyCommandMsg cmdMsg;
  String cmdName;
  String ackStatus;
  String errMsg;
  if (!parseTherapyCommandJson((const char *)payload, (size_t)length, cmdMsg, cmdName, ackStatus, errMsg)) {
    publishMqttAckImmediate(cmdName.c_str(), ackStatus.c_str(), errMsg.c_str());
    return;
  }

  if (cmdQueue == nullptr || xQueueSend(cmdQueue, &cmdMsg, pdMS_TO_TICKS(10)) != pdTRUE) {
    publishMqttAckImmediate(cmdName.c_str(), "error", "Antrean perintah Core 1 sedang penuh");
  }
}

// ============================================
// KONFIGURASI & TUGAS JARINGAN DUAL-CORE (CORE 0)
// ============================================
void setupMqtt() {
  buildUniqueClientId();

  mqttCredsConfigured = isConfiguredText(EMQX_USERNAME) && isConfiguredText(EMQX_PASSWORD);

  // Wajib: validasi TLS penuh memakai Root CA DigiCert Global Root G2 (TANPA setInsecure!)
  secureClient.setCACert(EMQX_ROOT_CA);
  secureClient.setHandshakeTimeout(TLS_HANDSHAKE_TIMEOUT_SEC);
  secureClient.setConnectionTimeout(MQTT_SOCKET_TIMEOUT_SEC * 1000UL);

  mqttClient.setServer(MQTT_BROKER_HOST, MQTT_BROKER_PORT);
  mqttClient.setCallback(onMqttMessage);
  mqttClient.setBufferSize(MQTT_BUFFER_SIZE);
  mqttClient.setKeepAlive(MQTT_KEEPALIVE_SEC);
  mqttClient.setSocketTimeout(MQTT_SOCKET_TIMEOUT_SEC);

  Serial.print("MQTT ClientID: ");
  Serial.println(mqttClientId);
  if (!mqttCredsConfigured) {
    mqttWarnedUnconfigured = true;
    Serial.println("MQTT Creds  : Belum dikonfigurasi di secrets.h (mode lokal tetap berjalan)");
  }
}

void checkAndPublishStatusTransition(const SharedDeviceSnapshot &snap) {
  if (!mqttClient.connected()) {
    return;
  }

  bool hardwareStateChanged =
    !statusSnapshotValid ||
    (snap.sensorConnected != lastPubSensorOk) ||
    (snap.magnetUsable != lastPubMagnetOk) ||
    (snap.magnetTooWeak != lastPubMagnetWeak) ||
    (snap.magnetTooStrong != lastPubMagnetStrong) ||
    (snap.monitoring != lastPubMonitoring) ||
    (snap.motorState != lastPubMotorState) ||
    (snap.therapyStatus != lastPubTherapyStatus) ||
    (snap.therapyPhase != lastPubTherapyPhase) ||
    (snap.therapyCompletedCycles != lastPubCycles);

  bool deviceStateChanged =
    !statusSnapshotValid ||
    (lastPubDeviceStatus != snap.deviceStatus);

  if (!hardwareStateChanged && !deviceStateChanged) {
    return;
  }

  // Hysteresis kecil untuk perubahan status batas sudut agar tidak membanjiri broker
  if (!hardwareStateChanged && (millis() - lastStatusPubMs < STATUS_HYSTERESIS_MS)) {
    return;
  }

  if (!snap.sensorConnected) {
    publishMqttStatusFromSnapshot(snap, "Komunikasi I2C sensor AS5600 terputus (I2C ERROR)");
  } else if (!snap.magnetDetected) {
    publishMqttStatusFromSnapshot(snap, "Magnet diametral AS5600 tidak terdeteksi (MD=0)");
  } else if (snap.magnetTooStrong) {
    publishMqttStatusFromSnapshot(snap, "SAFETY STOP: Medan magnet AS5600 terlalu kuat (MH=1 / AGC saturasi)");
  } else if (strcmp(snap.deviceStatus, "BATAS SUDUT") == 0) {
    publishMqttStatusFromSnapshot(snap, "Sudut aktual melewati batas operasional 90-180 derajat (BATAS SUDUT)");
  } else if (snap.motorState == MOTOR_TIMEOUT_STOP) {
    publishMqttStatusFromSnapshot(snap, "SAFETY STOP: Timeout gerak 7000 ms tercapai (TIMEOUT_STOP)");
  } else if (snap.motorState == MOTOR_FAULT_STOP) {
    publishMqttStatusFromSnapshot(snap, "SAFETY STOP: Penggerak motor dihentikan karena gangguan keselamatan (FAULT_STOP)");
  } else if (snap.therapyStatus == THERAPY_COMPLETED) {
    publishMqttStatusFromSnapshot(snap, "Sesi terapi CPM selesai (COMPLETED)");
  } else if (snap.therapyStatus == THERAPY_PAUSED) {
    publishMqttStatusFromSnapshot(snap, "Sesi terapi CPM dijeda (PAUSED)");
  } else if (snap.therapyStatus == THERAPY_RUNNING) {
    publishMqttStatusFromSnapshot(snap, "Terapi CPM aktif berjalan (RUNNING)");
  } else if (snap.motorState == MOTOR_TARGET_REACHED) {
    publishMqttStatusFromSnapshot(snap, "Posisi target sudut tercapai, motor berhenti (TARGET_REACHED)");
  } else if (snap.magnetTooWeak) {
    publishMqttStatusFromSnapshot(snap, "Peringatan kualitas magnet AS5600 lemah (ML=1), sudut tetap terbaca (MD=1)");
  } else if (snap.monitoring) {
    publishMqttStatusFromSnapshot(snap, "Monitoring AS5600 aktif, perangkat siap (READY)");
  } else {
    publishMqttStatusFromSnapshot(snap, "Sensor AS5600 normal, perangkat siap (IDLE)");
  }
}

void drainStaleNetworkQueues() {
  if (ackQueue != nullptr) {
    AckQueueMsg discardAck;
    while (xQueueReceive(ackQueue, &discardAck, 0) == pdTRUE) {}
  }
  if (statusEventQueue != nullptr) {
    StatusNotifyMsg discardNote;
    while (xQueueReceive(statusEventQueue, &discardNote, 0) == pdTRUE) {}
  }
}

void handleMqttTaskCore0() {
  if (!staConfigured || !mqttCredsConfigured) {
    netMqttConnected = false;
    drainStaleNetworkQueues();
    return;
  }

  bool wifiReady = (WiFi.status() == WL_CONNECTED);
  if (!wifiReady || !ntpSynced) {
    if (wasMqttConnected) {
      wasMqttConnected    = false;
      statusSnapshotValid = false;
    }
    netMqttConnected = false;
    drainStaleNetworkQueues();
    return;
  }

  if (mqttClient.connected()) {
    netMqttConnected = true;
    mqttClient.loop();

    if (ackQueue != nullptr) {
      AckQueueMsg ack;
      while (xQueueReceive(ackQueue, &ack, 0) == pdTRUE) {
        publishAckFromMsg(ack);
      }
    }

    SharedDeviceSnapshot snap;
    readDeviceSnapshot(snap);

    bool sentQueuedStatus = false;
    if (statusEventQueue != nullptr) {
      StatusNotifyMsg note;
      while (xQueueReceive(statusEventQueue, &note, 0) == pdTRUE) {
        publishMqttStatusFromSnapshot(snap, note.message);
        sentQueuedStatus = true;
      }
    }

    if (!sentQueuedStatus) {
      checkAndPublishStatusTransition(snap);
    }

    unsigned long nowMs = millis();
    if (nowMs - lastCore0TelemetryMs >= TELEMETRY_INTERVAL_MS) {
      lastCore0TelemetryMs = nowMs;
      publishMqttTelemetryFromSnapshot(snap);
    }
    return;
  }

  netMqttConnected = false;
  if (wasMqttConnected) {
    wasMqttConnected    = false;
    statusSnapshotValid = false;
    Serial.print("Koneksi MQTT terputus, state=");
    Serial.println(mqttClient.state());
  }

  drainStaleNetworkQueues();

  if (millis() - lastMqttAttemptMs < mqttBackoffMs) {
    return;
  }
  lastMqttAttemptMs = millis();

  // Last Will and Testament (LWT) retained ke knee-cpm/status
  const char *lwtPayload =
    "{\"device_status\":\"OFFLINE\",\"sensor_status\":\"OFFLINE\",\"magnet_status\":\"OFFLINE\",\"calibrated\":false,\"angle_valid\":false,\"monitoring\":false,\"motor_state\":\"OFFLINE\",\"therapy_status\":\"OFFLINE\",\"direction\":\"NONE\",\"completed_cycles\":0,\"target_cycles\":0,\"target_angle\":null,\"message\":\"Koneksi MQTT ESP32 terputus (LWT)\"}";

  Serial.print("Menghubungkan ke EMQX Cloud TLS (");
  Serial.print(MQTT_BROKER_HOST);
  Serial.print(":");
  Serial.print(MQTT_BROKER_PORT);
  Serial.println(")...");

  bool connected = mqttClient.connect(
    mqttClientId,
    EMQX_USERNAME,
    EMQX_PASSWORD,
    TOPIC_STATUS,
    1,
    true,
    lwtPayload
  );

  if (connected) {
    mqttBackoffMs       = MQTT_BACKOFF_MIN_MS;
    wasMqttConnected    = true;
    netMqttConnected    = true;
    statusSnapshotValid = false;

    Serial.println("MQTT TLS TERHUBUNG ke EMQX Cloud!");
    bool subOk = mqttClient.subscribe(TOPIC_COMMAND, 1);
    Serial.print("Subscribe QoS 1 ");
    Serial.print(TOPIC_COMMAND);
    Serial.println(subOk ? " : OK" : " : GAGAL");

    SharedDeviceSnapshot snap;
    readDeviceSnapshot(snap);
    publishMqttStatusFromSnapshot(
      snap,
      !snap.magnetUsable
        ? "ESP32 terhubung, periksa sensor/magnet AS5600 (I2C/MD/MH)"
        : (snap.magnetTooWeak
            ? "ESP32 siap (MD=1, peringatan ML=1 magnet lemah)"
            : "ESP32 siap (IDLE)")
    );
  } else {
    netMqttConnected = false;
    int rc = mqttClient.state();
    Serial.print("MQTT TLS gagal, rc=");
    Serial.print(rc);
    Serial.print(" | coba lagi dalam ");
    Serial.print(mqttBackoffMs / 1000UL);
    Serial.println(" dtk");

    // Backoff bertahap non-blocking agar tidak membanjiri broker
    unsigned long nextBackoff = mqttBackoffMs * 2UL;
    mqttBackoffMs = (nextBackoff > MQTT_BACKOFF_MAX_MS) ? MQTT_BACKOFF_MAX_MS : nextBackoff;
  }
}

void mqttNetworkTask(void *pvParameters) {
  (void)pvParameters;
  for (;;) {
    handleWiFiTask();
    handleNtpTask();
    netStaConnected = (WiFi.status() == WL_CONNECTED);
    netNtpSynced    = ntpSynced;
    handleMqttTaskCore0();
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}

// ============================================
// OLED DISPLAY
// ============================================
void updateOLED() {
  if (!oledAvailable) {
    return;
  }

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);

  bool mqttUp = netMqttConnected;
  bool staUp  = netStaConnected;

  // Header + Ringkasan Koneksi MQTT
  display.setCursor(0, 0);
  display.print("CPM MONITOR");
  display.setCursor(86, 0);
  if (mqttUp) {
    display.print("MQ:OK");
  } else if (staConfigured && staUp) {
    display.print("MQ:..");
  } else {
    display.print("MQ:--");
  }
  display.drawLine(0, 10, 127, 10, SSD1306_WHITE);

  // Baris Status Monitoring & Sensor / Siklus CPM
  display.setCursor(0, 13);
  if (therapyMode == THERAPY_MODE_CPM && (therapyStatus == THERAPY_RUNNING || therapyStatus == THERAPY_PAUSED || therapyStatus == THERAPY_COMPLETED)) {
    display.print(getTherapyStatusStr());
    display.print(" C:");
    display.print(therapyCompletedCycles);
    display.print("/");
    display.println(therapyTargetCycles);
  } else {
    display.print(monitoring ? "MON:ON " : "MON:OFF");
    display.print("  ");
    display.println(sensorConnected ? (magnetTooWeak && magnetDetected && !magnetTooStrong ? "SNS:WARN" : "SNS:OK") : "SNS:ERR");
  }

  // Baris Status Magnet (AS5600 MD / ML / MH)
  display.setCursor(0, 22);
  display.print("MAG: ");
  display.println(getMagnetStatusStr());

  // Area Utama: Sudut Aktual atau Peringatan Keselamatan (I2C / MD=0 / MH=1)
  if (!sensorConnected) {
    display.setCursor(0, 36);
    display.println("SENSOR: ERROR (I2C)");
  } else if (!magnetDetected) {
    display.setCursor(0, 36);
    display.println("MAGNET NOT FOUND");
  } else if (magnetTooStrong) {
    display.setCursor(0, 36);
    display.println("MAGNET TOO STRONG");
  } else if (!angleValid) {
    display.setCursor(0, 36);
    display.println("ANGLE INVALID");
  } else {
    display.setTextSize(2);
    display.setCursor(0, 34);
    display.print(relativeAngle, 1);
    display.print((char)247);

    display.setTextSize(1);
    display.setCursor(86, 38);
    if (isAngleOutOfBounds()) {
      display.print("LIMIT!");
    } else if (!zeroReferenceValid) {
      display.print("UNCAL");
    } else if (!monitoring) {
      display.print("IDLE");
    } else if (therapyStatus == THERAPY_PAUSED) {
      display.print("PAUSE");
    }
  }

  // Baris Footer Status Jaringan / MQTT
  display.setTextSize(1);
  display.setCursor(0, 56);
  if (!mqttCredsConfigured || !staConfigured) {
    display.print("LOCAL AP MODE");
  } else if (mqttUp) {
    display.print("MQTT:ONLINE TLS");
  } else if (staUp) {
    display.print(netNtpSynced ? "MQTT:RECONNECT" : "WIFI:OK NTP..");
  } else {
    display.print("WIFI:RETRY / AP OK");
  }

  display.display();
}

// ============================================
// SETUP (DUAL-CORE: CORE 1 KONTROL, CORE 0 MQTT/WIFI)
// ============================================
void setup() {
  // Pastikan pin DRV8833 langsung berada di kondisi aman saat boot/reset
  initMotorDriverSafe();

  Serial.begin(115200);

  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(I2C_CLOCK_HZ);
  Wire.setTimeOut(I2C_TIMEOUT_MS);

  pinMode(BUTTON_ONOFF, INPUT_PULLUP);
  pinMode(BUTTON_CAL, INPUT_PULLUP);

  // OLED (tetap non-fatal bila dilepas saat bench test agar fitur lain berjalan)
  oledAvailable = display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR);
  if (!oledAvailable) {
    Serial.println("OLED ERROR: SSD1306 tidak terdeteksi di 0x3C (lanjut tanpa OLED)");
  }

  loadZeroReferenceFromNvs();
  setupWiFi();
  setupWebServer();
  setupMqtt();

  // Inisialisasi antrean lintas-core dan snapshot awal sebelum Core 0 dimulai
  cmdQueue         = xQueueCreate(8, sizeof(TherapyCommandMsg));
  ackQueue         = xQueueCreate(8, sizeof(AckQueueMsg));
  statusEventQueue = xQueueCreate(8, sizeof(StatusNotifyMsg));

  // Baca kondisi sensor awal sebelum loop dimulai
  updateSensorTask();
  lastSensorMs = millis();
  syncSharedSnapshot();
  updateOLED();
  lastOLEDMs = millis();

  // Task WiFi/NTP/MQTT TLS berjalan eksklusif pada Core 0 agar loop Core 1 tidak pernah terblokir TLS I/O
  xTaskCreatePinnedToCore(
    mqttNetworkTask,
    "mqtt_net",
    10240,
    nullptr,
    1,
    &mqttTaskHandle,
    0
  );
}

// ============================================
// MAIN LOOP - CORE 1 (NON-BLOCKING)
// ============================================
void loop() {
  unsigned long nowMs = millis();

  // 1. WebServer lokal (AP & STA fallback)
  server.handleClient();

  // 2. Pembacaan tombol fisik (prioritas respons lokal, selalu dapat menghentikan motor)
  if (buttonPressed(btnOnOff)) {
    setMonitoring(!monitoring);
  }
  if (buttonPressed(btnCal)) {
    calibrateAt90();
  }

  // 3. Pembacaan AS5600 periodik ~10 Hz
  if (nowMs - lastSensorMs >= SENSOR_INTERVAL_MS) {
    lastSensorMs = nowMs;
    updateSensorTask();
  }

  // 4. Proses perintah terapi/motor yang datang dari Core 0 MQTT
  if (cmdQueue != nullptr) {
    TherapyCommandMsg incomingCmd;
    while (xQueueReceive(cmdQueue, &incomingCmd, 0) == pdTRUE) {
      executeTherapyCommand(incomingCmd);
    }
  }

  // 5. Evaluasi safety guard, siklus CPM otomatis, & kontrol PWM DRV8833
  updateMotorControlTask();

  // 6. Sinkronkan snapshot terbaru untuk telemetry/status Core 0
  syncSharedSnapshot();

  // 7. Pembaruan layar OLED ~5 Hz
  if (nowMs - lastOLEDMs >= OLED_INTERVAL_MS) {
    lastOLEDMs = nowMs;
    updateOLED();
  }
}
