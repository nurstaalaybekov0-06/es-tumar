// Пороги детектора падения — те же, что у телефона
// (frontend/src/features/safety/fallConfig.ts, ТЗ 8.9.3, Приложение Б).
// Меняешь здесь — поменяй и там, чтобы «Тумар» и телефон вели себя одинаково.
#pragma once

#define FALL_SAMPLE_MS            20      // 50 Гц
#define FALL_FREE_FALL_G          0.4f    // свободное падение: |a| ниже…
#define FALL_FREE_FALL_MIN_MS     80      // …не меньше столько мс
#define FALL_IMPACT_WINDOW_MS     1000    // удар ищем столько мс после начала падения
#define FALL_IMPACT_G             2.5f    // удар после свободного падения
#define FALL_IMPACT_NO_FF_G       3.0f    // удар без свободного падения
#define FALL_STILL_FROM_MS        2000    // окно неподвижности после удара: начало…
#define FALL_STILL_TO_MS          7000    // …и конец
#define FALL_STILL_STD_G          0.15f   // неподвижность: σ(|a|) ниже
#define FALL_STILL_MIN_SAMPLES    20
#define FALL_COOLDOWN_MS          60000   // повторно не срабатывает
#define FALL_ALARM_SECONDS        30      // отсчёт до сообщения семье
