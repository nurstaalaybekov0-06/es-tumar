import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";

import { HomeScreen } from "../ElderHome";

const post = vi.hoisted(() => vi.fn(async () => "sent" as const));
vi.mock("@/lib/outbox", () => ({ outbox: () => ({ post }) }));

const ME: Schemas["DeviceMe"] = {
  id: "r1", display_name: "Апа", locale: "ru", grammatical_gender: "f", timezone: "Asia/Bishkek",
  home_address: null, home_lat: null, home_lng: null, support_level: "independent", wears_glasses: false,
  hearing_aid: false, show_results_to_elder: false, checkin_enabled: true, checkin_deadline: "11:00:00",
  checked_in_today: false, fall_detection_enabled: false, consent_given: true, test_due: false,
  practiced_today: true, screenings_done: 0, messages: [], relatives: [],
};

function show(over: Partial<Schemas["DeviceMe"]> = {}) {
  const router = createMemoryRouter([{ path: "/app", element: <HomeScreen me={{ ...ME, ...over }} /> }], { initialEntries: ["/app"] });
  render(<RouterProvider router={router} />);
}

const card = () => screen.queryByRole("heading", { name: "Доброе утро! Всё хорошо?" });

beforeEach(async () => {
  localStorage.clear();
  post.mockClear();
  await i18n.changeLanguage("ru");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T02:15:00Z")); // 08:15 в Бишкеке
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("утренняя отметка на главном экране (ТЗ 5.2, 8.19)", () => {
  it("с 05:00 до срока — карточка; «Я в порядке» уходит через outbox, карточка сменяется «Спасибо»", async () => {
    show();
    expect(card()).toBeInTheDocument();
    const ok = screen.getByRole("button", { name: "Я в порядке" });
    expect(ok).toHaveClass("min-h-control-xl");
    await userEvent.setup({ advanceTimers: () => undefined }).click(ok);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ kind: "checkin", body: { client_ts: "2026-11-30T02:15:00.000Z" } });
    expect(screen.getByRole("status")).toHaveTextContent("Спасибо! Хорошего дня");
    expect(card()).toBeNull();

    // Нажатие запомнено: без сети карточка не вернётся, пока отметка не дойдёт до сервера.
    cleanup();
    show();
    expect(card()).toBeNull();
    expect(screen.queryByText("Спасибо! Хорошего дня")).toBeNull();
  });

  it("в «Простом экране» тоже есть, если семья включила; кыргызский текст", async () => {
    await act(() => i18n.changeLanguage("ky"));
    show({ support_level: "supervised" });
    expect(screen.getByRole("heading", { name: "Кутман таң! Баары жакшыбы?" })).toHaveClass("text-elder-h");
    expect(screen.getByRole("button", { name: "Мен жакшымын" })).toBeInTheDocument();
  });

  it("нет карточки: выключена, уже отметился, до 05:00, после срока", () => {
    show({ checkin_enabled: false });
    expect(card()).toBeNull();
    cleanup();
    show({ checked_in_today: true });
    expect(card()).toBeNull();
    cleanup();
    vi.setSystemTime(new Date("2026-11-29T22:30:00Z")); // 04:30
    show();
    expect(card()).toBeNull();
    cleanup();
    vi.setSystemTime(new Date("2026-11-30T05:00:00Z")); // 11:00
    show();
    expect(card()).toBeNull();
  });
});
