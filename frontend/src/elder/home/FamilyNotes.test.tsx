import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { deviceToken } from "@/lib/deviceToken";

import { FamilyNotes } from "./FamilyNotes";
import { AUTOPLAY_EVERY_MS, AUTOPLAY_KEY, shouldAutoplay, type DeviceMessage } from "./notes";

const voice = vi.hoisted(() => ({
  playAudio: vi.fn(async () => true),
  speakRussian: vi.fn(() => true),
  stopSpeech: vi.fn(),
}));
vi.mock("@/lib/voice", () => voice);

const fetchMock = vi.fn(async (_request: Request) => Response.json({ played_at: "2026-12-02T06:00:00Z" }));

function note(id: string, over: Partial<DeviceMessage> = {}): DeviceMessage {
  return {
    id, kind: "day_note", text: `Сообщение ${id}`, voice_url: null, photo_url: null, author_name: "Нурлан",
    created_at: "2026-12-02T05:00:00Z", played_at: null, ...over,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  localStorage.clear();
  Object.values(voice).forEach((fn) => fn.mockClear());
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(deviceToken, "read").mockReturnValue("device-token-1234567890abcdef");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("сообщения дня на телефоне (ТЗ 8.18.1, 8.16.2)", () => {
  it("карточки «От семьи» по порядку, без открыток; голос семьи и отметка «прослушано»", async () => {
    render(
      <FamilyNotes
        simple={false}
        messages={[note("a", { voice_url: "https://storage.test/a.m4a" }), note("b"), note("p", { kind: "postcard" })]}
      />,
    );
    const region = screen.getByRole("region", { name: "От семьи" });
    const cards = within(region).getAllByRole("article");
    expect(cards.map((c) => within(c).getByText(/^Сообщение/).textContent)).toEqual(["Сообщение a", "Сообщение b"]);
    await userEvent.setup().click(within(cards[0]!).getByRole("button", { name: /Послушать/ }));
    expect(voice.playAudio).toHaveBeenCalledWith("https://storage.test/a.m4a");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const request = fetchMock.mock.calls[0]![0];
    expect(new URL(request.url).pathname).toBe("/api/device/messages/a/played");
    expect(request.headers.get("X-Device-Token")).toBe("device-token-1234567890abcdef");
    // Без голоса на русском — синтез речи, без отметки «прослушано».
    await userEvent.setup().click(within(cards[1]!).getByRole("button", { name: /Послушать/ }));
    expect(voice.speakRussian).toHaveBeenCalledWith("Сообщение b");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(voice.playAudio).toHaveBeenCalledTimes(1);
  });

  it("кыргызский без записи — только текст, без кнопки", async () => {
    await i18n.changeLanguage("ky");
    render(<FamilyNotes simple={false} messages={[note("a"), note("b", { voice_url: "https://storage.test/b.m4a" })]} />);
    const cards = within(screen.getByRole("region", { name: "Үй-бүлөдөн" })).getAllByRole("article");
    expect(within(cards[0]!).queryByRole("button")).not.toBeInTheDocument();
    expect(within(cards[1]!).getByRole("button", { name: /Угуу/ })).toBeInTheDocument();
  });

  it("нет сообщений — блока нет", () => {
    const { container } = render(<FamilyNotes simple messages={[note("p", { kind: "postcard" })]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("«Простой экран» озвучивает свежее при открытии, но не чаще раза в 30 минут", () => {
    const { unmount } = render(<FamilyNotes simple messages={[note("a"), note("b")]} />);
    expect(voice.speakRussian).toHaveBeenCalledTimes(1);
    expect(voice.speakRussian).toHaveBeenCalledWith("Сообщение a");
    unmount();
    expect(voice.stopSpeech).toHaveBeenCalled();
    render(<FamilyNotes simple messages={[note("a"), note("b")]} />);
    expect(voice.speakRussian).toHaveBeenCalledTimes(1);
    localStorage.setItem(AUTOPLAY_KEY, String(Date.now() - AUTOPLAY_EVERY_MS));
    render(<FamilyNotes simple messages={[note("c")]} />);
    expect(voice.speakRussian).toHaveBeenCalledTimes(2);
  });

  it("обычный экран сам не озвучивает", () => {
    render(<FamilyNotes simple={false} messages={[note("a")]} />);
    expect(voice.speakRussian).not.toHaveBeenCalled();
    expect(voice.playAudio).not.toHaveBeenCalled();
  });

  it("правило частоты автоозвучивания", () => {
    const now = 10 * AUTOPLAY_EVERY_MS;
    expect(shouldAutoplay(null, now)).toBe(true);
    expect(shouldAutoplay(now - AUTOPLAY_EVERY_MS + 1, now)).toBe(false);
    expect(shouldAutoplay(now - AUTOPLAY_EVERY_MS, now)).toBe(true);
    expect(shouldAutoplay(now + 60_000, now)).toBe(true);
    expect(shouldAutoplay(Number.NaN, now)).toBe(true);
  });
});
