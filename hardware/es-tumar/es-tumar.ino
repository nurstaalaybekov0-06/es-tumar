// «Эс Тумар» — носимая кнопка-трекер для тех, кто не пользуется смартфоном.
// ESP32 + 3 кнопки + MPU6050 (падение) + NEO-6M (GPS) + зуммер/вибро.
// Ходит в существующий API «Эс» как обычное «устройство пожилого» (X-Device-Token):
//   POST /device/sos       — красная (удержать) «Мне плохо», жёлтая (удержать) «Я потерялся»
//   POST /device/fall      — падение: 30 с на «Я в порядке», иначе тревога семье
//   POST /device/checkin   — зелёная: утренняя отметка «Я в порядке»
//   GET  /device/today + POST /device/reminder-events/{id}/confirm — лекарства
//   POST /device/heartbeat — точка GPS раз в минуту → геозона на сервере
// Telegram-уведомления семье шлёт сервер, как и для телефона.
//
// Библиотеки (Arduino Library Manager): ArduinoJson ≥ 7, TinyGPSPlus.
// Плата: «ESP32 Dev Module» (esp32 by Espressif ≥ 2.0).

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <ArduinoJson.h>
#include <time.h>
#include "config.h"
#include "fall_config.h"
#if USE_GPS
#include <TinyGPSPlus.h>
TinyGPSPlus gps;
HardwareSerial gpsSerial(2);
#endif

// ---------- Сигналы пожилому: звук + вибрация + свет ----------

void signalOn(bool on) {
  digitalWrite(PIN_BUZZER, on ? HIGH : LOW);
  digitalWrite(PIN_VIBRO, on ? HIGH : LOW);
  digitalWrite(PIN_LED, on ? HIGH : LOW);
}

void pattern(int times, int onMs, int offMs) {
  for (int i = 0; i < times; i++) {
    signalOn(true);
    delay(onMs);
    signalOn(false);
    delay(offMs);
  }
}

void signalSent() { pattern(2, 80, 80); }          // «отправлено»
void signalQueued() { pattern(1, 600, 100); }      // «нет сети, повторю»
void signalReminder() { pattern(3, 300, 300); }    // «пора лекарство»
void signalAlarm() { pattern(2, 500, 300); }       // «вы упали?»

// ---------- Время ----------

bool timeSynced() { return time(nullptr) > 1700000000; }

String isoNow() {
  time_t t = time(nullptr);
  struct tm tmv;
  gmtime_r(&t, &tmv);
  char buf[32];
  strftime(buf, sizeof buf, "%Y-%m-%dT%H:%M:%SZ", &tmv);
  return String(buf);
}

// "2026-12-05T08:00:00Z" / "…00.123456+06:00" → секунды Unix. 0 — не разобрали.
int64_t parseIso(const char* s) {
  if (!s || strlen(s) < 19) return 0;
  int y, mo, d, h, mi, se;
  if (sscanf(s, "%4d-%2d-%2dT%2d:%2d:%2d", &y, &mo, &d, &h, &mi, &se) != 6) return 0;
  // дни от 1970-01-01 (алгоритм days_from_civil)
  y -= mo <= 2;
  int era = (y >= 0 ? y : y - 399) / 400;
  unsigned yoe = (unsigned)(y - era * 400);
  unsigned doy = (153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5 + d - 1;
  unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  int64_t days = (int64_t)era * 146097 + (int64_t)doe - 719468;
  int64_t epoch = days * 86400 + h * 3600 + mi * 60 + se;
  const char* p = s + 19;
  while (*p == '.' || isdigit((unsigned char)*p)) p++;
  if (*p == '+' || *p == '-') {
    int oh = 0, om = 0;
    sscanf(p + 1, "%2d:%2d", &oh, &om);
    int off = oh * 3600 + om * 60;
    epoch += (*p == '+') ? -off : off;
  }
  return epoch;
}

// ---------- HTTP ----------

int api(const char* method, const String& path, const String& body, String* out = nullptr) {
  if (WiFi.status() != WL_CONNECTED) return -1;
  String url = String(API_BASE) + path;
  WiFiClient plain;
  WiFiClientSecure secure;
  secure.setInsecure();  // TODO: на пилоте — проверка корневого сертификата
  HTTPClient http;
  if (url.startsWith("https://")) http.begin(secure, url);
  else http.begin(plain, url);
  http.setTimeout(20000);  // Render на бесплатном тарифе просыпается долго
  http.addHeader("X-Device-Token", DEVICE_TOKEN);
  http.addHeader("Content-Type", "application/json");
  int code = strcmp(method, "GET") == 0 ? http.GET() : http.POST(body);
  if (out && code > 0) *out = http.getString();
  http.end();
  Serial.printf("[api] %s %s -> %d\n", method, path.c_str(), code);
  return code;
}

// Outbox: тревога без сети не теряется. client_ts одинаковый при повторах —
// сервер не задвоит тревогу.
struct Pending { String path; String body; bool used; };
Pending outbox[8];
uint32_t lastOutboxTry = 0;

void sendOrQueue(const String& path, const String& body) {
  int code = api("POST", path, body);
  if (code >= 200 && code < 300) { signalSent(); return; }
  if (code >= 400 && code < 500 && code != 429) { Serial.println("[api] отклонено сервером"); return; }
  for (auto& p : outbox) {
    if (!p.used) { p.path = path; p.body = body; p.used = true; break; }
  }
  signalQueued();
}

void flushOutbox(uint32_t now) {
  if (now - lastOutboxTry < OUTBOX_RETRY_MS) return;
  lastOutboxTry = now;
  for (auto& p : outbox) {
    if (!p.used) continue;
    int code = api("POST", p.path, p.body);
    if ((code >= 200 && code < 300) || (code >= 400 && code < 500 && code != 429)) p.used = false;
    else return;  // сети всё ещё нет
  }
}

// ---------- Геопозиция ----------

String locJson() {
#if USE_GPS
  if (gps.location.isValid() && gps.location.age() < 120000) {
    float acc = gps.hdop.isValid() ? gps.hdop.hdop() * 5.0f : 50.0f;  // грубо: HDOP × 5 м
    return ",\"lat\":" + String(gps.location.lat(), 6) + ",\"lng\":" + String(gps.location.lng(), 6) +
           ",\"accuracy\":" + String(acc, 1);
  }
#endif
  return "";
}

String tsJson() { return timeSynced() ? ",\"client_ts\":\"" + isoNow() + "\"" : ""; }

// Тело только с client_ts: {"client_ts":"…"} или {}
String tsBody() { return timeSynced() ? "{\"client_ts\":\"" + isoNow() + "\"}" : String("{}"); }

// ---------- Действия ----------

void sendSos(const char* kind) {
  Serial.printf("SOS: %s\n", kind);
  sendOrQueue("/device/sos", String("{\"kind\":\"") + kind + "\"" + locJson() + tsJson() + "}");
}

void sendFall(const char* response, float peakG) {
  Serial.printf("FALL: %s peak=%.2f\n", response, peakG);
  sendOrQueue("/device/fall", String("{\"response\":\"") + response + "\",\"peak_g\":" +
                                  String(min(peakG, 50.0f), 2) + locJson() + tsJson() + "}");
}

void sendCheckin() {
  Serial.println("CHECKIN");
  sendOrQueue("/device/checkin", tsBody());
}

// ---------- Лекарства ----------

String dueEvents[8];
int dueCount = 0;
uint32_t lastPoll = 0, lastRemind = 0;

void pollReminders() {
  String body;
  if (api("GET", "/device/today", "", &body) != 200) return;
  JsonDocument doc;
  if (deserializeJson(doc, body)) return;
  int64_t serverNow = parseIso(doc["server_time"].as<const char*>());
  dueCount = 0;
  for (JsonObject e : doc["events"].as<JsonArray>()) {
    const char* status = e["status"] | "";
    const char* id = e["id"].as<const char*>();
    bool open = !strcmp(status, "pending") || !strcmp(status, "notified");
    if (!open || !(e["requires_confirmation"] | false)) continue;
    if (!id || parseIso(e["scheduled_for"].as<const char*>()) > serverNow) continue;
    const char* snooze = e["snoozed_until"].as<const char*>();
    if (snooze && parseIso(snooze) > serverNow) continue;
    if (dueCount < 8) dueEvents[dueCount++] = String(id);
  }
  Serial.printf("[reminders] пора: %d\n", dueCount);
}

void confirmDue() {
  for (int i = 0; i < dueCount; i++) {
    api("POST", "/device/reminder-events/" + dueEvents[i] + "/confirm", tsBody());
  }
  dueCount = 0;
  signalSent();
}

// ---------- Датчик падения (MPU6050, ±8 g) ----------

bool mpuOk = false;

bool mpuInit() {
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.beginTransmission(0x68); Wire.write(0x6B); Wire.write(0x00);  // проснуться
  if (Wire.endTransmission() != 0) return false;
  Wire.beginTransmission(0x68); Wire.write(0x1C); Wire.write(0x10);  // ±8 g
  return Wire.endTransmission() == 0;
}

float readG() {
  Wire.beginTransmission(0x68); Wire.write(0x3B); Wire.endTransmission(false);
  if (Wire.requestFrom(0x68, 6) != 6) return 1.0f;
  int16_t ax = (Wire.read() << 8) | Wire.read();
  int16_t ay = (Wire.read() << 8) | Wire.read();
  int16_t az = (Wire.read() << 8) | Wire.read();
  const float lsb = 4096.0f;  // LSB/g при ±8 g
  float x = ax / lsb, y = ay / lsb, z = az / lsb;
  return sqrtf(x * x + y * y + z * z);
}

enum FallState { F_IDLE, F_FREEFALL, F_STILL, F_ALARM };
FallState fstate = F_IDLE;
uint32_t ffStart = 0, impactAt = 0, alarmAt = 0, lastAlarmEnd = 0, lastSample = 0, lastAlarmBeep = 0;
float peakG = 0, sum = 0, sumSq = 0;
int nStill = 0;

void startImpact(uint32_t now, float g) {
  impactAt = now; peakG = g; sum = sumSq = 0; nStill = 0; fstate = F_STILL;
}

void finishAlarm(const char* response) {
  sendFall(response, peakG);
  fstate = F_IDLE; ffStart = 0; lastAlarmEnd = millis();
}

void fallTick(uint32_t now) {
  if (!mpuOk || fstate == F_ALARM || now - lastSample < FALL_SAMPLE_MS) return;
  lastSample = now;
  if (now - lastAlarmEnd < FALL_COOLDOWN_MS && lastAlarmEnd) return;
  float g = readG();
  switch (fstate) {
    case F_IDLE:
      if (g >= FALL_IMPACT_NO_FF_G) { startImpact(now, g); break; }
      if (g < FALL_FREE_FALL_G) {
        if (!ffStart) ffStart = now;
        else if (now - ffStart >= FALL_FREE_FALL_MIN_MS) fstate = F_FREEFALL;
      } else ffStart = 0;
      break;
    case F_FREEFALL:
      if (g >= FALL_IMPACT_G) startImpact(now, g);
      else if (now - ffStart > FALL_IMPACT_WINDOW_MS) { fstate = F_IDLE; ffStart = 0; }
      break;
    case F_STILL: {
      uint32_t dt = now - impactAt;
      if (dt < FALL_STILL_FROM_MS) { peakG = max(peakG, g); break; }
      if (dt <= FALL_STILL_TO_MS) { sum += g; sumSq += g * g; nStill++; break; }
      float mean = nStill ? sum / nStill : 0;
      float sd = nStill ? sqrtf(max(0.0f, sumSq / nStill - mean * mean)) : 1;
      if (nStill >= FALL_STILL_MIN_SAMPLES && sd < FALL_STILL_STD_G) {
        fstate = F_ALARM; alarmAt = now; lastAlarmBeep = 0;
        Serial.printf("Похоже на падение: peak=%.2f g, σ=%.3f\n", peakG, sd);
      } else { fstate = F_IDLE; ffStart = 0; }
      break;
    }
    default: break;
  }
}

// ---------- Кнопки ----------

struct Button { uint8_t pin; uint32_t downAt; bool fired; };
Button red{PIN_BTN_RED, 0, false}, yellow{PIN_BTN_YELLOW, 0, false}, green{PIN_BTN_GREEN, 0, false};

// 1 — короткое нажатие (на отпускании), 2 — удержание HOLD_MS (сразу), 0 — ничего
int readButton(Button& b, uint32_t now) {
  bool down = digitalRead(b.pin) == LOW;
  if (down) {
    if (!b.downAt) { b.downAt = now; b.fired = false; }
    if (!b.fired && now - b.downAt >= HOLD_MS) { b.fired = true; return 2; }
    return 0;
  }
  int r = 0;
  if (b.downAt && !b.fired && now - b.downAt >= 50) r = 1;  // 50 мс — антидребезг
  b.downAt = 0;
  return r;
}

// ---------- Основной цикл ----------

uint32_t lastBeat = 0, lastWifiTry = 0;

void heartbeat() {
  String fs = mpuOk ? "available" : "unavailable";
  api("POST", "/device/heartbeat", "{\"fall_sensor\":\"" + fs + "\"" + locJson() + tsJson() + "}");
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BTN_RED, INPUT_PULLUP);
  pinMode(PIN_BTN_YELLOW, INPUT_PULLUP);
  pinMode(PIN_BTN_GREEN, INPUT_PULLUP);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_VIBRO, OUTPUT);
  pinMode(PIN_LED, OUTPUT);
#if USE_GPS
  gpsSerial.begin(9600, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);
#endif
  mpuOk = mpuInit();
  Serial.printf("MPU6050: %s\n", mpuOk ? "ok" : "нет");
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(250);
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  pattern(1, 150, 0);  // «включился»
}

void loop() {
  uint32_t now = millis();
#if USE_GPS
  while (gpsSerial.available()) gps.encode(gpsSerial.read());
#endif
  if (WiFi.status() != WL_CONNECTED && now - lastWifiTry >= 10000) { lastWifiTry = now; WiFi.reconnect(); }

  fallTick(now);

  int r = readButton(red, now), y = readButton(yellow, now), gr = readButton(green, now);

  if (fstate == F_ALARM) {
    // «Вы упали?» — зелёная: всё хорошо; красная: нужна помощь; молчание 30 с — тревога.
    if (gr) finishAlarm("confirmed_ok");
    else if (r) finishAlarm("needs_help");
    else if (now - alarmAt >= FALL_ALARM_SECONDS * 1000UL) finishAlarm("no_response");
    else if (now - lastAlarmBeep >= 3000) { lastAlarmBeep = now; signalAlarm(); }
    return;
  }

  if (r == 2) sendSos("sos");
  if (y == 2) sendSos("lost");
  if (gr == 1) {
    if (dueCount > 0) confirmDue();  // «Принял лекарство»
    else sendCheckin();              // «Я в порядке»
  }

  if (now - lastPoll >= REMINDERS_POLL_MS || !lastPoll) { lastPoll = now; pollReminders(); }
  if (dueCount > 0 && now - lastRemind >= REMIND_REPEAT_MS) { lastRemind = now; signalReminder(); }
  if (now - lastBeat >= HEARTBEAT_MS || !lastBeat) { lastBeat = now; heartbeat(); }
  flushOutbox(now);
}
