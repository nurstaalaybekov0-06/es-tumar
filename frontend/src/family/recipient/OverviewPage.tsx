import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { Button } from "@/ui/Button";
import { ErrorState, LoadingState } from "@/ui/states";

import { OverviewView } from "./OverviewView";
import { useOverview } from "./useRecipientData";

/** `/family/:rid` — обзор близкого (ТЗ 6.1). */
export function OverviewPage() {
  const { t, i18n } = useTranslation();
  const { rid = "" } = useParams();
  const overview = useOverview(rid, i18n.language);
  if (overview.isPending) return <LoadingState text={t("common.loading")} />;
  if (overview.isError) {
    return <ErrorState message={t("family.overview.loadError")} actions={<Button onClick={() => void overview.refetch()}>{t("common.retry")}</Button>} />;
  }
  return <OverviewView data={overview.data} rid={rid} />;
}
