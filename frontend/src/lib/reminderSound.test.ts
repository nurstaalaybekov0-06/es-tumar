import { expect, it, vi } from "vitest";

import { playReminder, type ReminderSoundDeps, stopReminder } from "./reminderSound";

function deps(available: string[], speech = true): ReminderSoundDeps & { order: string[] } {
  const order: string[] = [];
  return {
    order,
    chime: vi.fn(async () => {
      order.push("chime");
      return true;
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

const reminder = { voiceUrl: "https://storage.test/voice.webm", kind: "medication" as const, text: "Утренние таблетки" };

it("сначала сигнал, затем голос семьи", async () => {
  const d = deps(["https://storage.test/voice.webm"]);
  expect(await playReminder({ ...reminder, lang: "ky" }, d)).toBe("voice");
  expect(d.order).toEqual(["chime", "https://storage.test/voice.webm"]);
});

it("без голоса семьи — записанная фраза по типу", async () => {
  const d = deps(["/audio/ky/med_time.mp3"]);
  expect(await playReminder({ ...reminder, voiceUrl: null, lang: "ky" }, d)).toBe("phrase");
  expect(d.order).toEqual(["chime", "/audio/ky/med_time.mp3"]);
});

it("голос не загрузился и записи нет — для ru синтез речи", async () => {
  const d = deps([]);
  expect(await playReminder({ ...reminder, lang: "ru" }, d)).toBe("speech");
  expect(d.order).toEqual([
    "chime",
    "https://storage.test/voice.webm",
    "/audio/ru/med_time.mp3",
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


it("уход во время сигнала отменяет голос и фолбэки", async () => {
  const d = deps([]);
  let finish!: (played: boolean) => void;
  d.chime = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
  const playback = playReminder({ ...reminder, lang: "ru" }, d);
  stopReminder();
  finish(true);
  expect(await playback).toBeUndefined();
  expect(d.playAudio).not.toHaveBeenCalled();
  expect(d.speak).not.toHaveBeenCalled();
});

it("уход во время запуска записи не запускает другой источник", async () => {
  const d = deps([]);
  let finish!: (played: boolean) => void;
  d.playAudio = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
  const playback = playReminder({ ...reminder, lang: "ru" }, d);
  await Promise.resolve();
  stopReminder();
  finish(false);
  expect(await playback).toBeUndefined();
  expect(d.playAudio).toHaveBeenCalledExactlyOnceWith(reminder.voiceUrl);
  expect(d.speak).not.toHaveBeenCalled();
});

it("если ни один источник не звучит, экран сможет предложить ручное воспроизведение", async () => {
  const d = deps([], false);
  d.chime = async () => false;
  expect(await playReminder({ ...reminder, lang: "ky" }, d)).toBe("unavailable");
});
