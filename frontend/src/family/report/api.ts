/** PDF-отчёт для врача (ТЗ 8.11): скачивание из кабинета. */
import { api } from "@/api/client";
import { ApiFailure } from "@/family/reminders/api";
import type { Language } from "@/i18n";
import { saveBlob } from "@/lib/download";

/** Период отчёта по умолчанию — как у сервера и Telegram `/report`. */
export const REPORT_DAYS = 90;

export async function downloadReportPdf(rid: string, lang: Language, days = REPORT_DAYS): Promise<void> {
  const { data, response } = await api.GET("/api/recipients/{rid}/report.pdf", {
    params: { path: { rid }, query: { lang, days } },
    parseAs: "blob",
  });
  if (!response.ok || !(data instanceof Blob)) throw new ApiFailure(response.status, "");
  saveBlob(data, `es-report-${new Date().toISOString().slice(0, 10)}.pdf`);
}
