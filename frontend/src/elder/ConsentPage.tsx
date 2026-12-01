import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { api, type Schemas } from "@/api/client";
import { isLanguage } from "@/i18n";
import { deviceToken } from "@/lib/deviceToken";
import { playPhrase, stopSpeech } from "@/lib/voice";

import { ElderLayout } from "./ElderLayout";
import { BigButton } from "./ui/BigButton";
import { deviceMeKey, useDeviceSession } from "./useDeviceMe";

/** Согласие пожилого (ТЗ 4.3, шаг 6): вопрос озвучивается, ответ сохраняется на сервере. */
export function ConsentPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = useDeviceSession();
  const heading = useRef<HTMLHeadingElement>(null);
  const lang = isLanguage(i18n.language) ? i18n.language : "ky";
  const question = t("elder.consent.question");

  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    void playPhrase("consent_question", question, lang);
    return stopSpeech;
  }, [question, lang]);

  const consent = useMutation({
    mutationFn: async () => {
      if (!session.token) throw new Error("consent");
      const { response } = await api.POST("/api/device/consent", { headers: { "X-Device-Token": session.token } });
      if (!response.ok) throw new Error("consent");
    },
    onSuccess: async () => {
      const queryKey = deviceMeKey(session.version);
      await queryClient.cancelQueries({ queryKey });
      if (deviceToken.session() !== session) return;
      queryClient.setQueryData<Schemas["DeviceMe"]>(queryKey, (profile) =>
        profile && { ...profile, consent_given: true },
      );
      void navigate("/app", { replace: true });
    },
  });

  return (
    <ElderLayout className="justify-center">
      <h1 ref={heading} tabIndex={-1} className="text-elder-h font-semibold">
        {question}
      </h1>
      <BigButton variant="neutral" onClick={() => void playPhrase("consent_question", question, lang, { preferSpeech: true })}>
        <span aria-hidden="true">🔊</span> {t("elder.consent.listen")}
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
