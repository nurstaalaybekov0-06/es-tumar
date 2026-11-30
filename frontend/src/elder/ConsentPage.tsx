import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { api } from "@/api/client";
import { isLanguage } from "@/i18n";
import { playPhrase } from "@/lib/voice";

import { ElderLayout } from "./ElderLayout";
import { BigButton } from "./ui/BigButton";
import { DEVICE_ME_KEY } from "./useDeviceMe";

/** Согласие пожилого (ТЗ 4.3, шаг 6): вопрос озвучивается, ответ сохраняется на сервере. */
export function ConsentPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const lang = isLanguage(i18n.language) ? i18n.language : "ky";
  const question = t("elder.consent.question");

  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);

  const consent = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST("/api/device/consent");
      if (error) throw new Error("consent");
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: DEVICE_ME_KEY });
      navigate("/app", { replace: true });
    },
  });

  return (
    <ElderLayout home className="justify-center">
      <h1 ref={heading} tabIndex={-1} className="text-elder-h font-semibold">
        {question}
      </h1>
      <BigButton variant="neutral" onClick={() => void playPhrase("consent_question", question, lang)}>
        🔊 {t("elder.consent.listen")}
      </BigButton>
      {consent.isError && (
        <p role="alert" className="rounded-md border-2 border-apricot bg-apricot-soft p-4">
          {t("elder.consent.error")}
        </p>
      )}
      <BigButton onClick={() => consent.mutate()} disabled={consent.isPending}>
        {t("elder.consent.yes")}
      </BigButton>
    </ElderLayout>
  );
}
