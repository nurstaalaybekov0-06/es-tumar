import { useFallDetection } from "./useFallDetection";

/** Глобально на экранах пожилого, если семья включила детектор падения (ТЗ 8.9.3). */
export function FallDetection() {
  useFallDetection();
  return null;
}
