import type { Schemas } from "@/api/client";

export const recipientFixture: Schemas["RecipientOut"] = {
  id: "1f9c7423-31dd-4e7f-8a25-19800cccea95",
  full_name: "Бурул Асанова",
  display_name: "Апа",
  birth_year: 1955,
  locale: "ky",
  timezone: "Asia/Bishkek",
  grammatical_gender: null,
  education_years: 5,
  reads_writes: true,
  wears_glasses: false,
  hearing_aid: false,
  support_level: "supported",
  support_level_changed_at: null,
  show_results_to_elder: false,
  home_address: null,
  home_lat: null,
  home_lng: null,
  safe_zone_radius_m: 200,
  safe_zone_enabled: false,
  fall_detection_enabled: false,
  checkin_enabled: false,
  checkin_deadline: "09:00:00",
  home_checklist: {},
  os_setup: {},
  signal_level: "watch",
  last_seen_at: null,
  created_at: "2026-01-01T00:00:00Z",
  role: "owner",
};

export function pairingFixture(expiresIn = 900_000): Schemas["PairingCodeOut"] {
  return {
    code: "048216",
    expires_at: new Date(Date.now() + expiresIn).toISOString(),
    pair_url: "https://es.example/app/pair?code=048216",
  };
}
