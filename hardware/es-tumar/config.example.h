// Скопируй в config.h и заполни. config.h в git не попадает (.gitignore).
#pragma once

// Wi-Fi. На демо — точка доступа с телефона.
#define WIFI_SSID      "my-hotspot"
#define WIFI_PASS      "password"

// Бэкенд «Эс» с префиксом /api, без слэша в конце.
#define API_BASE       "https://<backend>.onrender.com/api"

// Токен устройства: POST /api/device/pair с кодом из кабинета семьи (см. README).
#define DEVICE_TOKEN   "paste-device-token-here"

// 1 — модуль GPS NEO-6M подключён, 0 — без GPS (тревоги уйдут без точки).
#define USE_GPS        1

// Пины ESP32 DevKit
#define PIN_BTN_RED     25   // «Мне плохо»: удержать 2 с
#define PIN_BTN_YELLOW  26   // «Я потерялся»: удержать 2 с
#define PIN_BTN_GREEN   27   // «Я в порядке» / «Принял лекарство» / отмена тревоги падения
#define PIN_BUZZER      14   // активный зуммер (через транзистор)
#define PIN_VIBRO       13   // вибромотор (через транзистор + диод)
#define PIN_LED         2    // встроенный светодиод
#define PIN_SDA         21   // MPU6050
#define PIN_SCL         22
#define PIN_GPS_RX      16   // ← TX модуля GPS
#define PIN_GPS_TX      17   // → RX модуля GPS

// Тайминги
#define HOLD_MS               2000    // удержание красной/жёлтой — защита от случайного нажатия
#define HEARTBEAT_MS          60000   // точка и «на связи» семье (геозона)
#define REMINDERS_POLL_MS     60000   // опрос лекарств
#define REMIND_REPEAT_MS      20000   // повтор сигнала, пока лекарство не отмечено
#define OUTBOX_RETRY_MS       5000    // повтор неотправленной тревоги
