import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { isLanguage } from "@/i18n";
import { playPhrase, stopSpeech } from "@/lib/voice";

import { BigButton } from "../ui/BigButton";

/** Инструкция с озвучкой, повтором и фокусом при смене вопроса. */
export function SpokenHeading({ phrase, text }: { phrase: string; text: string }) {
  const { t, i18n } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  const lang = isLanguage(i18n.language) ? i18n.language : "ky";
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [text]);
  useEffect(() => {
    const timer = window.setTimeout(() => void playPhrase(phrase, text, lang, { preferSpeech: true }), 0);
    return () => {
      window.clearTimeout(timer);
      stopSpeech();
    };
  }, [phrase, text, lang]);

  return (
    <>
      <h1 ref={heading} tabIndex={-1} className="text-elder-h font-semibold">{text}</h1>
      <BigButton variant="neutral" onClick={() => void playPhrase(phrase, text, lang, { preferSpeech: true })}>
        <span aria-hidden="true">🔊</span>
        {t("elder.repeat")}
      </BigButton>
    </>
  );
}
