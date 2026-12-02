/** Карточка «Если я потерялся» в кабинете (ТЗ 8.17, 10.4a). */
import { queryOptions } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";
import { ApiFailure } from "@/family/reminders/api";
import type { Language } from "@/i18n";

export type IdCard = Schemas["IdCardOut"];
export type IdCardScan = Schemas["IdCardScanOut"];
export type IdCardState = Schemas["IdCardState"];

/** Не больше двух телефонов на карточке (ТЗ 8.17.1). */
export const MAX_CARD_PHONES = 2;
export const SHOWN_NAME_MAX = 40;

export function idCardKey(rid: string) {
  return ["id-card", rid] as const;
}

export function idCardQuery(rid: string) {
  return queryOptions({
    queryKey: idCardKey(rid),
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/id-card", { params: { path: { rid } }, signal });
      if (error || !data) throw new Error("id-card");
      return data;
    },
  });
}

export async function issueCard(rid: string, body: Schemas["IdCardIn"]): Promise<IdCard> {
  const { data, error, response } = await api.POST("/api/recipients/{rid}/id-card", { params: { path: { rid } }, body });
  if (error || !data) throw new ApiFailure(response.status, "");
  return data;
}

export async function revokeCard(id: string): Promise<void> {
  const { response } = await api.DELETE("/api/id-cards/{card_id}", { params: { path: { card_id: id } } });
  if (!response.ok) throw new ApiFailure(response.status, "");
}

/** PDF с авторизацией: обычная ссылка не передаст токен семьи. */
export async function downloadCardPdf(rid: string, lang: Language): Promise<void> {
  const { data, response } = await api.GET("/api/recipients/{rid}/id-card.pdf", {
    params: { path: { rid }, query: { lang } },
    parseAs: "blob",
  });
  if (!response.ok || !(data instanceof Blob)) throw new ApiFailure(response.status, "");
  const url = URL.createObjectURL(data);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = "es-id-card.pdf";
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    // Некоторые браузеры начинают скачивание асинхронно.
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

/** Точка на карте OpenStreetMap — без ключей и трекеров. */
export function mapUrl(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
}
