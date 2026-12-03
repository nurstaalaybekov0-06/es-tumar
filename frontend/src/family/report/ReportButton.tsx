import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/states";

import { downloadReportPdf } from "./api";

/** «Скачать PDF-отчёт» для врача (ТЗ 6.1, 8.11, 8.24.3): язык отчёта — язык кабинета. */
export function ReportButton({ rid, className }: { rid: string; className?: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === "ky" ? "ky" : "ru";
  const pdf = useMutation({ mutationFn: () => downloadReportPdf(rid, lang) });
  return (
    <div className={className}>
      <Button variant="secondary" onClick={() => pdf.mutate()} disabled={pdf.isPending}>
        {pdf.isPending ? t("family.report.loading") : t("family.report.download")}
      </Button>
      {pdf.isError && <ErrorState message={t("family.report.error")} />}
    </div>
  );
}
