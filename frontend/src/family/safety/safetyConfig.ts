/** Пороги и константы страницы «Безопасность» (ТЗ 6.1, 8.9, 8.26). */
export const safetyConfig = {
  /** Ползунок радиуса домашней зоны, м (ТЗ 6.1): 100–2000, по умолчанию 500. */
  radius: { min: 100, max: 2000, step: 50, default: 500 },
  /** Точка старше — подсказка «Приложение закрыто…» (ТЗ 8.26). */
  staleLocationMinutes: 30,
  /** «Где сейчас»: трек за сутки (ТЗ 6.1). */
  trackHours: 24,
  /** Обновление «Где сейчас», пока страница открыта. */
  locationRefreshMs: 60_000,
  /** Карта без дома — Бишкек. */
  defaultCenter: { lat: 42.8746, lng: 74.5698 },
  zoom: { city: 12, home: 15 },
  tiles: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
  },
  /** История на странице: SOS, падения, выходы из зоны, сообщения нашедших, пропуски утренней отметки. */
  historyKinds: ["sos", "lost", "fall", "geofence_exit", "geofence_return", "lost_found", "checkin_missed"],
  historyLimit: 20,
} as const;

/**
 * Системные функции телефона (ТЗ 8.26) — ключи `care_recipients.os_setup` и файлов `content/{lang}/os-setup/*.md`.
 * TODO(QUESTION-20): названия пунктов меню в кыргызских инструкциях — как на телефоне с русским интерфейсом.
 */
export const OS_SETUP_ITEMS = ["location", "sos", "medical", "font", "home_screen"] as const;
export type OsSetupItem = (typeof OS_SETUP_ITEMS)[number];
