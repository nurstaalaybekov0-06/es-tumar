import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { playPhrase, stopSpeech, unlockAudio } from "./voice";

const speak = vi.fn();
const cancel = vi.fn();

class Utterance {
  lang = "";
  rate = 1;

  constructor(readonly text: string) {}
}

describe("озвучка инструкций", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("speechSynthesis", { speak, cancel });
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  });

  afterEach(() => {
    stopSpeech();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("разблокирует общий элемент настоящей тишиной и не прерывает следующую фразу", async () => {
    let silentPlay!: () => void;
    const play = vi.spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementationOnce(() => new Promise((resolve) => { silentPlay = resolve; }))
      .mockResolvedValue(undefined);
    unlockAudio();
    expect(play).toHaveBeenCalledOnce();
    const audio = play.mock.contexts[0] as HTMLAudioElement;
    expect(audio.getAttribute("src")).toMatch(/^data:audio\//);
    expect(audio.muted).toBe(false);

    expect(await playPhrase("consent_question", "Вы согласны?", "ru")).toBe(true);
    expect(play.mock.contexts[1]).toBe(audio);
    expect(audio.getAttribute("src")).toBe("/audio/ru/consent_question.mp3");
    vi.mocked(audio.pause).mockClear();
    silentPlay();
    await Promise.resolve();
    expect(audio.pause).not.toHaveBeenCalled();
  });

  it("предпочитает запись и использует один аудиоэлемент между этапами", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    expect(await playPhrase("clock_contour", "Круг", "ky")).toBe(true);
    const audio = play.mock.contexts[0] as HTMLAudioElement;
    expect(audio.getAttribute("src")).toBe("/audio/ky/clock_contour.mp3");
    expect(await playPhrase("clock_numbers", "Цифры", "ky")).toBe(true);
    expect(play.mock.contexts[1]).toBe(audio);
    expect(audio.getAttribute("src")).toBe("/audio/ky/clock_numbers.mp3");
    expect(speak).not.toHaveBeenCalled();

    audio.currentTime = 1;
    stopSpeech();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(audio.currentTime).toBe(0);
  });

  it("при отсутствии записи синтезирует только русский текст", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new Error("Missing recording"));
    expect(await playPhrase("clock_hands", "Нарисуйте стрелки", "ru")).toBe(true);
    expect(speak).toHaveBeenCalledWith(expect.objectContaining({ lang: "ru-RU", text: "Нарисуйте стрелки" }));
    expect(await playPhrase("clock_hands", "Жебелерди тартыңыз", "ky")).toBe(false);
    expect(speak).toHaveBeenCalledOnce();
  });

  it("по нажатию можно сразу запустить русский синтез речи", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play");
    const result = playPhrase("consent_question", "Вы согласны?", "ru", { preferSpeech: true });
    expect(speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ lang: "ru-RU", text: "Вы согласны?" }));
    expect(play).not.toHaveBeenCalled();
    expect(await result).toBe(true);
  });

  it.each(["уход", "замена"])("%s отменяет запоздалый переход на синтез речи", async (action) => {
    let fail!: (error: Error) => void;
    vi.spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValue(undefined);
    const pending = playPhrase("clock_contour", "Круг", "ru");
    if (action === "уход") stopSpeech();
    else await playPhrase("clock_numbers", "Цифры", "ru");
    fail(new Error("Aborted"));
    expect(await pending).toBe(false);
    expect(speak).not.toHaveBeenCalled();
  });
});
