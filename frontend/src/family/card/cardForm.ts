/** Выбор телефонов для карточки (ТЗ 8.17.1). */
import type { Relative } from "@/family/relatives/api";

import { MAX_CARD_PHONES, type IdCard } from "./api";

/** Родные с номером: экстренные первыми, дальше — в порядке списка. */
export function phoneRelatives(relatives: Relative[]): Relative[] {
  const withPhone = relatives.filter((relative) => relative.phone?.trim());
  return [...withPhone.filter((r) => r.is_emergency), ...withPhone.filter((r) => !r.is_emergency)];
}

/** Телефоны новой карточки: как в действующей, иначе первые 1–2 экстренных или любых с номером. */
export function initialPhones(card: IdCard | null, relatives: Relative[]): string[] {
  const available = phoneRelatives(relatives);
  if (card) {
    const ids = card.phone_relative_ids.filter((id) => available.some((r) => r.id === id));
    if (ids.length) return ids;
  }
  const emergency = available.filter((r) => r.is_emergency);
  return (emergency.length ? emergency : available).slice(0, MAX_CARD_PHONES).map((r) => r.id);
}
