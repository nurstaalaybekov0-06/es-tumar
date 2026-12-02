import { expect, it, vi } from "vitest";

import { playReminder, type ReminderSoundDeps } from "./reminderSound";

function deps(available: string[], speech = true): ReminderSoundDeps & { order: string[] } {
  const order: string[] = [];
  return {
    order,
    chime: vi.fn(async () => {
      order.push("chime");
    }),
    playAudio: vi.fn(async (src: string) => {
      order.push(src);
      return available.includes(src);
    }),
    speak: vi.fn((text: string) => {
      order.push(`speak:${text}`);
      return speech;
    }),
  };
}

const reminder = { voiceUrl: "https://storage.test/voice.webm", kind: "medication", text: "Утренние таблетки" };

it("сначала сигнал, затем голос семьи", async () => {
  const d = deps(["https://storage.test/voice.webm"]);
  expect(await playReminder({ ...reminder, lang: "ky" }, d)).toBe("voice");
  expect(d.order).toEqual(["chime", "https://storage.test/voice.webm"]);
});

it("без голоса семьи — записанная фраза по типу", async () => {
  const d = deps(["/audio/ky/reminder_medication.mp3"]);
  expect(await playReminder({ ...reminder, voiceUrl: null, lang: "ky" }, d)).toBe("phrase");
  expect(d.order).toEqual(["chime", "/audio/ky/reminder_medication.mp3"]);
});

it("голос не загрузился и записи нет — для ru синтез речи", async () => {
  const d = deps([]);
  expect(await playReminder({ ...reminder, lang: "ru" }, d)).toBe("speech");
  expect(d.order).toEqual([
    "chime",
    "https://storage.test/voice.webm",
    "/audio/ru/reminder_medication.mp3",
    "speak:Утренние таблетки",
  ]);
});

it("для ky без записи и для ru без синтеза — только сигнал", async () => {
  const ky = deps([]);
  expect(await playReminder({ ...reminder, voiceUrl: null, lang: "ky" }, ky)).toBe("chime");
  expect(ky.speak).not.toHaveBeenCalled();
  const ru = deps([], false);
  expect(await playReminder({ ...reminder, voiceUrl: null, lang: "ru" }, ru)).toBe("chime");
});
