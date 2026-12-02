/** Кому звонить и куда идти — для «Помощь», «Позвонить», «Мой дом» (ТЗ 5.2, 8.9.1). */
import type { Schemas } from "@/api/client";

export type DeviceRelative = Schemas["DeviceRelativeOut"];

/** `tel:` только с цифрами и `+`: пробелы и скобки ломают набор на части телефонов. */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

/** Родные с телефоном, экстренные первыми (сервер уже отдаёт их в таком порядке). */
export function callable(relatives: DeviceRelative[]): DeviceRelative[] {
  const withPhone = relatives.filter((r) => r.phone && r.phone.replace(/[^\d]/g, "").length > 0);
  return [...withPhone.filter((r) => r.is_emergency), ...withPhone.filter((r) => !r.is_emergency)];
}

/** Для SOS — экстренные контакты; если их нет, все, кому можно позвонить. */
export function emergencyContacts(relatives: DeviceRelative[]): DeviceRelative[] {
  const list = callable(relatives);
  const emergency = list.filter((r) => r.is_emergency);
  return emergency.length > 0 ? emergency : list;
}

/** Ссылка «Как дойти домой» пешком (ТЗ 5.2). */
export function wayHomeUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=walking`;
}
