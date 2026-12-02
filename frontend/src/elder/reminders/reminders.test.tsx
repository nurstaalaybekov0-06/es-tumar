import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";

import { NextReminderCard } from "./NextReminderCard";
import { ReminderScreen } from "./ReminderPage";
import { allDone, dismissed, dueEvent, nextEvent, type ReminderEvent, todayQuery } from "./reminders";
import { ReminderWatcher } from "./useReminderWatcher";

const playReminder = vi.hoisted(() => vi.fn(async () => "chime" as const));
vi.mock("@/lib/reminderSound", () => ({ playReminder, stopReminder: vi.fn() }));
const post = vi.hoisted(() => vi.fn(async () => "sent" as const));
vi.mock("@/lib/outbox", () => ({ outbox: () => ({ post }) }));

const NOW = Date.parse("2026-12-02T03:00:00Z"); // 09:00 в Бишкеке
const ZONE = "Asia/Bishkek";

function event(over: Partial<ReminderEvent> = {}): ReminderEvent {
  return {
    id: "e1",
    kind: "medication",
    title: "Утренние таблетки",
    dose_note: "1 белая + 1 жёлтая",
    scheduled_for: new Date(NOW - 60_000).toISOString(),
    status: "notified",
    snoozed_until: null,
    confirmed_at: null,
    requires_confirmation: true,
    photo_url: null,
    voice_url: null,
    ...over,
  };
}

function renderRoutes(element: React.ReactNode, path = "/app/reminder/e1", client = new QueryClient()) {
  const router = createMemoryRouter(
    [
      { path: "/app", element: <p>HOME</p> },
      { path: "/app/reminder/:eventId", element },
      { path: "/app/other", element },
      { path: "/app/check", element },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers({ now: NOW });
  playReminder.mockClear();
  post.mockClear();
  dismissed.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("выбор события", () => {
  it("показывает наступившее неотмеченное событие без активного «Позже» и не старше 2 часов", () => {
    const due = event();
    expect(dueEvent([due], NOW)?.id).toBe("e1");
    expect(dueEvent([event({ scheduled_for: new Date(NOW + 60_000).toISOString() })], NOW)).toBeUndefined();
    expect(dueEvent([event({ status: "confirmed" })], NOW)).toBeUndefined();
    expect(dueEvent([event({ snoozed_until: new Date(NOW + 60_000).toISOString() })], NOW)).toBeUndefined();
    expect(dueEvent([event({ snoozed_until: new Date(NOW - 1).toISOString() })], NOW)?.id).toBe("e1");
    expect(dueEvent([event({ scheduled_for: new Date(NOW - 3 * 3_600_000).toISOString() })], NOW)).toBeUndefined();
    expect(dueEvent([due], NOW, new Map([["e1", NOW + 1]]))).toBeUndefined();
  });

  it("следующее напоминание и «все выполнены»", () => {
    const later = event({ id: "e2", scheduled_for: new Date(NOW + 3_600_000).toISOString(), status: "pending" });
    expect(nextEvent([event({ status: "confirmed" }), later], NOW)?.id).toBe("e2");
    expect(allDone([event({ status: "confirmed" }), later], NOW)).toBe(false);
    expect(allDone([event({ status: "confirmed" }), event({ id: "e3", status: "missed" })], NOW)).toBe(true);
    expect(allDone([], NOW)).toBe(false);
  });
});

describe("экран напоминания", () => {
  it.each([
    ["medication", "female", "Выпила ✓"],
    ["medication", "male", "Выпил ✓"],
    ["medication", undefined, "Выпил(а) ✓"],
    ["water", "female", "Выпила ✓"],
    ["meal", "male", "Покушал ✓"],
    ["gas", "female", "Проверила ✓"],
    ["custom", "male", "Сделано ✓"],
  ] as const)("кнопка %s, род %s → «%s»", (kind, gender, label) => {
    renderRoutes(<ReminderScreen event={event({ kind })} gender={gender} zone={ZONE} />);
    expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
  });

  it("на кыргызском — «Ичтим ✓» и «Кийинчерээк»", async () => {
    await i18n.changeLanguage("ky");
    renderRoutes(<ReminderScreen event={event()} gender="female" zone={ZONE} />);
    expect(screen.getByRole("button", { name: "Ичтим ✓" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Кийинчерээк (10 мүн.)" })).toBeInTheDocument();
  });

  it("показывает время, дозу и повторяет звук каждые 2 минуты не больше 3 раз", async () => {
    renderRoutes(<ReminderScreen event={event()} gender={undefined} zone={ZONE} />);
    expect(screen.getByRole("heading", { name: "Утренние таблетки" })).toBeInTheDocument();
    expect(screen.getByText("1 белая + 1 жёлтая")).toBeInTheDocument();
    expect(screen.getByText("08:59")).toBeInTheDocument();
    expect(playReminder).toHaveBeenCalledTimes(1);
    expect(playReminder).toHaveBeenLastCalledWith({
      voiceUrl: null,
      kind: "medication",
      text: "Утренние таблетки. 1 белая + 1 жёлтая",
      lang: "ru",
    });
    await advance(2 * 60_000);
    expect(playReminder).toHaveBeenCalledTimes(2);
    await advance(2 * 60_000);
    await advance(10 * 60_000);
    expect(playReminder).toHaveBeenCalledTimes(3);
  });

  it("«Выпил ✓» отправляет отметку со временем нажатия, говорит «Спасибо» и через 2 с возвращает домой", async () => {
    const router = renderRoutes(<ReminderScreen event={event()} gender="male" zone={ZONE} />);
    fireEvent.click(screen.getByRole("button", { name: "Выпил ✓" }));
    await advance(0);
    expect(post).toHaveBeenCalledWith({ kind: "confirm", eventId: "e1", body: { client_ts: new Date(NOW).toISOString() } });
    expect(screen.getByRole("status")).toHaveTextContent("Спасибо! Вы молодец!");
    await advance(2_000);
    expect(router.state.location.pathname).toBe("/app");
    expect(dismissed.has("e1")).toBe(false);
  });

  it("«Позже» откладывает на сервере и уводит домой; без сети откладывает хотя бы на телефоне", async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError("offline");
    });
    vi.stubGlobal("fetch", fetcher);
    const router = renderRoutes(<ReminderScreen event={event()} gender={undefined} zone={ZONE} />);
    fireEvent.click(screen.getByRole("button", { name: "Позже (10 мин)" }));
    await advance(0);
    expect(router.state.location.pathname).toBe("/app");
    expect(dismissed.get("e1")).toBe(NOW + 10 * 60_000);
  });

  it("уже отмеченное событие показывает время отметки без кнопок", () => {
    renderRoutes(
      <ReminderScreen
        event={event({ status: "confirmed", confirmed_at: new Date(NOW - 5 * 60_000).toISOString() })}
        gender={undefined}
        zone={ZONE}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Отмечено в 08:55");
    expect(screen.queryByRole("button", { name: /✓/ })).toBeNull();
    expect(playReminder).not.toHaveBeenCalled();
  });
});

describe("наблюдатель и карточка", () => {
  it("открывает экран наступившего напоминания, но не прерывает проверку", async () => {
    const client = new QueryClient();
    client.setQueryData(todayQuery.queryKey, { server_time: new Date(NOW).toISOString(), events: [event()] });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ server_time: new Date(NOW).toISOString(), events: [event()] })));
    const router = renderRoutes(<ReminderWatcher />, "/app/other", client);
    await advance(25);
    expect(router.state.location.pathname).toBe("/app/reminder/e1");
  });

  it("во время проверки не открывает напоминание", async () => {
    const client = new QueryClient();
    client.setQueryData(todayQuery.queryKey, { server_time: new Date(NOW).toISOString(), events: [event()] });
    const router = renderRoutes(<ReminderWatcher />, "/app/check", client);
    await advance(20_000);
    expect(router.state.location.pathname).toBe("/app/check");
  });

  it("карточка: следующее напоминание или «все выполнены ✓»", () => {
    const later = event({ id: "e2", title: "Вечерние таблетки", scheduled_for: "2026-12-02T14:00:00Z", status: "pending" });
    const { rerender } = render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createMemoryRouter([{ path: "/", element: <NextReminderCard events={[later]} now={new Date(NOW)} zone={ZONE} /> }])} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("link")).toHaveTextContent("Следующее напоминание: 20:00 — Вечерние таблетки");
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={createMemoryRouter([{ path: "/", element: <NextReminderCard events={[event({ status: "confirmed" })]} now={new Date(NOW)} zone={ZONE} /> }])} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("link")).toHaveTextContent("Все напоминания на сегодня выполнены ✓");
    expect(screen.getByRole("link")).toHaveAttribute("href", "/app/today");
  });
});
