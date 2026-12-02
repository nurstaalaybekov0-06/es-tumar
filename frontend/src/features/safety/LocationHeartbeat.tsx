import { useLocationHeartbeat } from "./useLocationHeartbeat";

/** Глобально на экранах пожилого после согласия (ТЗ 5.2): отправка геопозиции. */
export function LocationHeartbeat() {
  useLocationHeartbeat();
  return null;
}
