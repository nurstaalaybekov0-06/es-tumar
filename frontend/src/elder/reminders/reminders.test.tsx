import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { deviceToken } from "@/lib/deviceToken";
import type { OutboxRequest } from "@/lib/outbox";
import { DEVICE_TOKEN_KEY } from "@/lib/session";

import { NextReminderCard } from "./NextReminderCard";
import { ReminderScreen } from "./ReminderPage";
import { TodayPage } from "./TodayPage";
import { allDone, dismissed, dueEvent, nextEvent, type ReminderEvent, todayQuery } from "./reminders";
import { ReminderWatcher } from "./useReminderWatcher";

const playReminder = vi.hoisted(() => vi.fn<() => Promise<"chime" | "unavailable">>());
const stopReminder = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reminderSound", () => ({ playReminder, stopReminder }));
const post = vi.hoisted(() => vi.fn<() => Promise<"sent" | "queued">>());
const confirmations = vi.hoisted(() => vi.fn<() => Promise<OutboxRequest[]>>());
vi.mock("@/lib/outbox", () => ({ outbox: () => ({ post, confirmations }) }));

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
  localStorage.setItem(DEVICE_TOKEN_KEY, "reminders-test-token");
  playReminder.mockReset().mockResolvedValue("chime");
  stopReminder.mockClear();
  post.mockReset().mockResolvedValue("sent");
  confirmations.mockReset().mockResolvedValue([]);
  dismissed.clear();
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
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
    expect(allDone([event({ status: "confirmed" }), event({ id: "e3", status: "missed" })], NOW)).toBe(false);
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
    expect(post).toHaveBeenCalledWith({ kind: "confirm", eventId: "e1", body: { client_ts: new Date(NOW).toISOString() } }, deviceToken.read());
    expect(screen.getByRole("status")).toHaveTextContent("Спасибо! Вы молодец!");
    await advance(2_000);
    expect(router.state.location.pathname).toBe("/app");
    expect(dismissed.has("e1")).toBe(false);
  });

  it("«Позже» откладывает на телефоне сразу, даже если сеть не отвечает", async () => {
    const fetcher = vi.fn((_request: Request) => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetcher);
    const router = renderRoutes(<ReminderScreen event={event()} gender={undefined} zone={ZONE} />);
    fireEvent.click(screen.getByRole("button", { name: "Позже (10 мин)" }));
    await advance(0);
    expect(router.state.location.pathname).toBe("/app");
    expect(dismissed.get("e1")).toBe(NOW + 10 * 60_000);
    const request = fetcher.mock.calls[0]?.[0];
    expect(await request?.json()).toEqual({ minutes: 10 });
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
    client.setQueryData(todayQuery(deviceToken.session().version, deviceToken.read()).queryKey, { server_time: new Date(NOW).toISOString(), events: [event()] });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ server_time: new Date(NOW).toISOString(), events: [event()] })));
    const router = renderRoutes(<ReminderWatcher />, "/app/other", client);
    await advance(25);
    expect(router.state.location.pathname).toBe("/app/reminder/e1");
  });

  it("во время проверки не открывает напоминание", async () => {
    const client = new QueryClient();
    client.setQueryData(todayQuery(deviceToken.session().version, deviceToken.read()).queryKey, { server_time: new Date(NOW).toISOString(), events: [event()] });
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


it("уходит после «Спасибо», даже если сеть не отвечает", async () => {
  post.mockImplementation(() => new Promise(() => undefined));
  const router = renderRoutes(<ReminderScreen event={event()} gender="male" zone={ZONE} />);
  fireEvent.click(screen.getByRole("button", { name: "Выпил ✓" }));
  await advance(1_999);
  expect(router.state.location.pathname).toBe("/app/reminder/e1");
  await advance(1);
  expect(router.state.location.pathname).toBe("/app");
});

it("уход без ответа останавливает звук и не отправляет отметку", async () => {
  const router = renderRoutes(<ReminderScreen event={event()} gender="male" zone={ZONE} />);
  fireEvent.click(screen.getByRole("link", { name: "Домой" }));
  await advance(0);
  expect(router.state.location.pathname).toBe("/app");
  expect(stopReminder).toHaveBeenCalled();
  expect(dismissed.get("e1")).toBe(NOW + 10 * 60_000);
  expect(post).not.toHaveBeenCalled();
});

it("предлагает «Послушать» при блокировке звука", async () => {
  playReminder.mockResolvedValueOnce("unavailable");
  const media = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  renderRoutes(<ReminderScreen event={event()} gender="male" zone={ZONE} />);
  await advance(0);
  fireEvent.click(screen.getByRole("button", { name: "Послушать" }));
  expect(playReminder).toHaveBeenCalledTimes(2);
  await advance(0);
  expect(screen.queryByRole("button", { name: "Послушать" })).toBeNull();
  media.mockRestore();
});

it("«Сегодня» сохраняет локальную отметку поверх свежего ответа с устаревшим статусом", async () => {
  let serverStatus = event();
  post.mockImplementation(() => new Promise(() => undefined));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const options = todayQuery(deviceToken.session().version, deviceToken.read());
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    if (new URL(request.url).pathname === "/api/device/me") return Response.json({ timezone: ZONE });
    return Response.json({ server_time: new Date(NOW).toISOString(), events: [serverStatus] });
  }));
  renderRoutes(<TodayPage />, "/app/other", client);
  await advance(10);
  fireEvent.click(screen.getByRole("button", { name: "Выпил(а) ✓" }));
  fireEvent.click(screen.getByRole("button", { name: "Выпил(а) ✓" }));
  expect(post).toHaveBeenCalledTimes(1);
  await advance(10);
  expect(screen.queryByRole("button", { name: "Выпил(а) ✓" })).toBeNull();
  expect(screen.getByText("Отмечено на телефоне в 09:00")).toBeInTheDocument();
  await act(() => client.invalidateQueries({ queryKey: options.queryKey }));
  await advance(10);
  expect(screen.getByText("Отмечено на телефоне в 09:00")).toBeInTheDocument();
  serverStatus = event({ status: "confirmed", confirmed_at: new Date(NOW + 60_000).toISOString() });
  await act(() => client.invalidateQueries({ queryKey: options.queryKey }));
  await advance(10);
  expect(screen.getByText("Отмечено в 09:01")).toBeInTheDocument();
});

it("после новой загрузки наблюдатель не открывает напоминание, уже отмеченное в outbox", async () => {
  confirmations.mockResolvedValueOnce([{
    kind: "confirm", eventId: "e1", body: { client_ts: new Date(NOW).toISOString() },
  }]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    server_time: new Date(NOW).toISOString(), events: [event()],
  })));
  const router = renderRoutes(<ReminderWatcher />, "/app/other");
  await advance(15_020);
  expect(router.state.location.pathname).toBe("/app/other");
});

it("локальное «Позже» использует часы телефона даже при большой поправке на сервер", () => {
  const oneHour = 3_600_000;
  expect(dueEvent([event()], NOW, new Map([["e1", NOW - oneHour + 1]]), NOW - oneHour))
    .toBeUndefined();
});
