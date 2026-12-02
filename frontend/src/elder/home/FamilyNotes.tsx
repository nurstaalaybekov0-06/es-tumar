import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import type { Language } from "@/i18n";
import { stopSpeech } from "@/lib/voice";
import { cn } from "@/ui/cn";

import { BigButton } from "../ui/BigButton";
import { canListen, claimAutoplay, dayNotes, listen, type DeviceMessage } from "./notes";

/** Карточки «От семьи» на главном экране (ТЗ 5.2, 8.18.1): до 3 сообщений, свежие сверху, «🔊 Послушать». */
export function FamilyNotes({ messages, simple }: { messages: readonly DeviceMessage[]; simple: boolean }) {
  const { t, i18n } = useTranslation();
  const lang: Language = i18n.language === "ky" ? "ky" : "ru";
  const notes = dayNotes(messages);
  const first = notes[0];

  useEffect(() => {
    if (!simple || !first || !canListen(first, lang) || !claimAutoplay()) return;
    void listen(first, lang);
  }, [simple, first, lang]);

  useEffect(() => () => stopSpeech(), []);

  if (notes.length === 0) return null;
  return (
    <section aria-label={t("messages.fromFamily")} className="flex flex-col gap-3">
      {notes.map((note) => (
        <article key={note.id} className="flex flex-col gap-3 rounded-lg border-2 border-lake bg-paper p-4">
          <p className="text-elder font-semibold">{t("messages.fromFamily")}</p>
          <p className={cn("wrap-anywhere", simple ? "text-elder-h font-semibold" : "text-elder-lg")}>{note.text}</p>
          {canListen(note, lang) && (
            <BigButton variant="neutral" onClick={() => void listen(note, lang)}>
              <span aria-hidden="true">🔊</span> {t("messages.listen")}
            </BigButton>
          )}
        </article>
      ))}
    </section>
  );
}
