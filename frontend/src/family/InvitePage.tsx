import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router";

import { api } from "@/api/client";
import { PublicLayout } from "@/public/PublicLayout";
import { Button, ButtonLink } from "@/ui/Button";
import { ErrorState } from "@/ui/states";

import { useAuth } from "./auth/authContext";

/**
 * `/invite/:token`: после входа (с возвратом сюда) — подтверждение кнопкой, без автоматического вступления
 * при открытии ссылки; затем обзор близкого.
 */
export function InvitePage() {
  const { t } = useTranslation();
  const { token = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { sessionSignal } = useAuth();
  const accept = useMutation({
    mutationFn: async () => {
      const { data, error, response } = await api.POST("/api/invites/{token}/accept", {
        params: { path: { token } }, signal: sessionSignal,
      });
      if (error || !data) throw new Error(String(response.status));
      return data;
    },
    onSuccess: async (data) => {
      if (sessionSignal?.aborted) return;
      await queryClient.invalidateQueries({ queryKey: ["recipients"] });
      if (!sessionSignal?.aborted) void navigate(`/family/${data.recipient_id}`, { replace: true });
    },
  });
  // 400 INVITE_INVALID (истекло, использовано), 404/422 — неверный токен; сбой сети и 5xx — «попробуйте ещё раз».
  const invalid = accept.isError && ["400", "404", "422"].includes(accept.error.message);
  return (
    <PublicLayout>
      <section className="max-w-xl py-4 sm:py-8">
        <h1 className="font-display text-2xl font-semibold sm:text-3xl">{t("family.invite.title")}</h1>
        {invalid ? (
          <ErrorState className="mt-6" message={t("family.invite.invalid")} actions={<ButtonLink to="/family">{t("family.invite.toFamily")}</ButtonLink>} />
        ) : (
          <>
            <p className="mt-4 text-lg">{t("family.invite.lead")}</p>
            {accept.isError && <ErrorState className="mt-6" message={t("common.error")} />}
            <Button size="lg" className="mt-6 max-sm:w-full" disabled={accept.isPending} aria-busy={accept.isPending} onClick={() => accept.mutate()}>
              {t(accept.isPending ? "common.loading" : "family.invite.accept")}
            </Button>
          </>
        )}
      </section>
    </PublicLayout>
  );
}
