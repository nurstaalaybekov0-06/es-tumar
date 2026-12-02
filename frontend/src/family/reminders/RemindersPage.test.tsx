import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { recipientFixture } from "@/test/recipient";

import type { Reminder, ReminderEvent } from "./api";
import { RemindersPage } from "./RemindersPage";
import { VOICE_RECORD_MS, VoiceNoteRecorder } from "./VoiceNoteRecorder";

// 12:00 по Бишкеку (UTC+6), среда 2 декабря.
const NOW = new Date("2026-12-02T06:00:00Z");
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const calls = () => fetchMock.mock.calls.map(([r]) => r as Request);
// В jsdom `request.formData()` с файлом зависает, поэтому поле и имя файла смотрим при сборке формы.
const appendSpy = vi.spyOn(FormData.prototype, "append");
const appended = () => appendSpy.mock.calls.map(([name, value, filename]) => [name, filename ?? (value as File).name]);
const sent = (method: string, path: string) => calls().filter((r) => r.method === method && new URL(r.url).pathname === path);

const REMINDER: Reminder = {
  id: "m1", recipient_id: "r1", kind: "medication", title: "Утренние таблетки", dose_note: "1 белая + 1 жёлтая",
  drugs: [{ name: "Амлодипин", dose: "5 мг" }], times: ["08:00", "20:00"], days_of_week: [1, 2, 3, 4, 5, 6, 7],
  requires_confirmation: true, escalate_after_min: 30, active: true, photo_url: null, voice_url: null,
  created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z",
};

function event(id: string, scheduled_for: string, status: ReminderEvent["status"], extra: Partial<ReminderEvent> = {}): ReminderEvent {
  return {
    id, reminder_id: "m1", kind: "medication", title: "Утренние таблетки", scheduled_for, status, notified_at: null,
    snoozed_until: null, confirmed_at: null, confirmed_by: null, escalated_at: null, late: false, ...extra,
  };
}

const EVENTS = [
  event("y1", "2026-12-01T02:00:00Z", "confirmed", { confirmed_by: "elder", confirmed_at: "2026-12-01T02:05:00Z" }),
  event("e1", "2026-12-02T02:00:00Z", "missed", { escalated_at: "2026-12-02T02:30:00Z" }),
  event("e2", "2026-12-02T03:00:00Z", "confirmed", { confirmed_by: "family", late: true }),
  event("e3", "2026-12-02T14:00:00Z", "pending"),
];

type Handler = (request: Request) => Response | undefined | Promise<Response | undefined>;

/** Сервер с состоянием: после изменений повторное чтение списка и истории отдаёт новое. */
const db = { reminders: [REMINDER], events: EVENTS };

function serve(extra: Handler = () => undefined) {
  db.reminders = [REMINDER];
  db.events = EVENTS;
  fetchMock.mockImplementation(async (request: Request) => {
    const custom = await extra(request);
    if (custom) return custom;
    const { pathname } = new URL(request.url);
    if (pathname === "/api/recipients/r1") return json({ ...recipientFixture, id: "r1" });
    if (pathname === "/api/recipients/r1/reminders" && request.method === "GET") return json(db.reminders);
    if (pathname === "/api/recipients/r1/reminder-events") return json({ events: db.events, adherence_7d: 86, adherence_30d: null });
    throw new Error(`Unexpected ${request.method} ${pathname}`);
  });
}

function renderPage() {
  const router = createMemoryRouter([{ path: "/family/:rid/reminders", element: <RemindersPage /> }], { initialEntries: ["/family/r1/reminders"] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const savedReminder = (over: Partial<Reminder> = {}): Reminder => ({ ...REMINDER, id: "new1", title: "Обед", kind: "meal", drugs: [], dose_note: null, times: ["08:00"], requires_confirmation: false, ...over });

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  fetchMock.mockReset();
  appendSpy.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("страница напоминаний (ТЗ 6.1, 8.7.1, 8.7.5)", () => {
  it("список, соблюдение режима и история за 14 дней по местному времени близкого", async () => {
    serve();
    renderPage();
    const card = await screen.findByRole("article", { name: "Утренние таблетки" });
    expect(within(card).getByText("08:00")).toBeInTheDocument();
    expect(within(card).getByText("Амлодипин — 5 мг")).toBeInTheDocument();
    expect(within(card).getByText(/Каждый день · Нужна отметка\. Если её нет через 30 мин — сообщим семье/)).toBeInTheDocument();
    expect(screen.getByText("7 дней — 86%, 30 дней — нет данных")).toBeInTheDocument();

    const history = await screen.findByRole("region", { name: "История за 14 дней" });
    const table = within(history).getByRole("table");
    expect(within(table).getAllByRole("button")).toHaveLength(14);
    const today = within(table).getByRole("button", { name: /^среда, 2 декабря, сегодня: / });
    expect(today).toHaveAttribute("aria-pressed", "true");
    expect(today).toHaveAccessibleName("среда, 2 декабря, сегодня: отмечено: 1, не отмечено: 1, скоро: 1");
    expect(today).toHaveClass("bg-level-notable-bg");
    expect(within(history).getByText("отмечено · отметила семья, с опозданием")).toBeInTheDocument();
    // Пропущенное в 08:00 можно отметить; 20:00 — ещё рано (больше часа до времени).
    expect(within(history).getAllByRole("button", { name: /^Отметить вручную/ })).toHaveLength(1);

    const user = userEvent.setup();
    await user.click(within(table).getByRole("button", { name: /^вторник, 1 декабря/ }));
    expect(within(history).getByText("отмечено · отмечено на телефоне")).toBeInTheDocument();
    expect(within(history).queryByRole("button", { name: /^Отметить вручную/ })).not.toBeInTheDocument();
  });

  it("«Отметить вручную» в истории — confirmed_by = family", async () => {
    serve((request) => {
      if (new URL(request.url).pathname === "/api/reminder-events/e1/confirm") {
        const confirmed = event("e1", "2026-12-02T02:00:00Z", "confirmed", { confirmed_by: "family", late: true });
        db.events = db.events.map((e) => (e.id === "e1" ? confirmed : e));
        return json(confirmed);
      }
    });
    renderPage();
    const history = await screen.findByRole("region", { name: "История за 14 дней" });
    await userEvent.setup().click(within(history).getByRole("button", { name: "Отметить вручную: 08:00, Утренние таблетки" }));
    expect(sent("POST", "/api/reminder-events/e1/confirm")).toHaveLength(1);
    await waitFor(() => expect(within(history).getAllByText("отмечено · отметила семья, с опозданием")).toHaveLength(2));
    expect(within(history).queryByRole("button", { name: /^Отметить вручную/ })).not.toBeInTheDocument();
  });

  it("создание: ошибки с фокусом, умолчания по типу, чипы времени и тело запроса", async () => {
    serve(async (request) => {
      if (request.method === "POST" && new URL(request.url).pathname === "/api/recipients/r1/reminders") return json(savedReminder(), 201);
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "+ Новое напоминание" }));
    expect(screen.getByRole("heading", { name: "Новое напоминание" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByText("Напишите название")).toBeInTheDocument();
    expect(screen.getByText("Добавьте хотя бы одно время")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Название" })).toHaveFocus();
    expect(sent("POST", "/api/recipients/r1/reminders")).toHaveLength(0);

    const confirm = screen.getByRole("checkbox", { name: /Требует подтверждения/ });
    expect(confirm).toBeChecked();
    expect(screen.getByRole("group", { name: "Препараты и дозы" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /Еда/ }));
    expect(confirm).not.toBeChecked();
    expect(screen.queryByRole("group", { name: "Препараты и дозы" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Заметка" })).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: "Название" }), "Обед");
    const time = screen.getByRole("textbox", { name: "Время" });
    await user.type(time, "13:00{Enter}");
    await user.type(time, "8:00");
    await user.click(screen.getByRole("button", { name: "Добавить время" }));
    expect(within(screen.getByRole("list", { name: "Время" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["08:00×", "13:00×"]);
    await user.type(time, "8.00{Enter}");
    expect(screen.getByText("Это время уже добавлено")).toBeInTheDocument();
    await user.clear(time);
    await user.type(time, "25:00{Enter}");
    expect(screen.getByText("Время в формате ЧЧ:ММ, например 08:00")).toBeInTheDocument();
    await user.clear(time);
    await user.click(screen.getByRole("button", { name: "Убрать 13:00" }));
    expect(time).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Сб" }));
    await user.click(screen.getByRole("button", { name: "Вс" }));
    expect(screen.getByRole("button", { name: "Сб" })).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText("Напоминание сохранено")).toHaveAttribute("role", "status");
    const [post] = sent("POST", "/api/recipients/r1/reminders");
    expect(await post?.json()).toEqual({
      kind: "meal", title: "Обед", dose_note: null, drugs: [], times: ["08:00"], days_of_week: [1, 2, 3, 4, 5],
      requires_confirmation: false, escalate_after_min: 30, active: true,
    });
    expect(screen.queryByRole("heading", { name: "Новое напоминание" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Новое напоминание" })).toHaveFocus();
  });

  it("фото не загрузилось — напоминание уже сохранено, повтор идёт через PATCH", async () => {
    let photoFails = true;
    serve(async (request) => {
      const { pathname } = new URL(request.url);
      if (request.method === "POST" && pathname === "/api/recipients/r1/reminders") return json(savedReminder(), 201);
      if (request.method === "PATCH" && pathname === "/api/reminders/new1") return json(savedReminder());
      if (pathname === "/api/reminders/new1/photo") {
        if (photoFails) {
          photoFails = false;
          return json({ code: "STORAGE_UNAVAILABLE", detail: "File storage is not available" }, 503);
        }
        return json(savedReminder({ photo_url: "https://storage/photo.jpg" }));
      }
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "+ Новое напоминание" }));
    await user.click(screen.getByRole("radio", { name: /Еда/ }));
    await user.type(screen.getByRole("textbox", { name: "Название" }), "Обед");
    await user.type(screen.getByRole("textbox", { name: "Время" }), "8:00");
    const input = screen.getByLabelText("Фото таблеток или упаковки", { selector: "input" });

    const anyFile = userEvent.setup({ applyAccept: false });
    await anyFile.upload(input, new File(["x".repeat(16)], "doc.pdf", { type: "application/pdf" }));
    expect(screen.getByText("Подойдут JPEG, PNG или WebP")).toBeInTheDocument();
    await user.upload(input, new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.jpg", { type: "image/jpeg" }));
    expect(screen.getByText("Фото больше 5 МБ — выберите поменьше")).toBeInTheDocument();
    await user.upload(input, new File(["jpeg"], "pills.jpg", { type: "image/jpeg" }));
    expect(screen.getByText("Новое фото загрузится при сохранении")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText(/Напоминание сохранено, но фото не загрузилось: хранилище файлов недоступно\./)).toBeInTheDocument();
    expect(sent("POST", "/api/recipients/r1/reminders")).toHaveLength(1);
    const [upload] = sent("POST", "/api/reminders/new1/photo");
    expect(upload?.headers.get("Content-Type")).toMatch(/^multipart\/form-data; boundary=/);
    expect(appended()).toEqual([["file", "pills.jpg"]]);

    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText("Напоминание сохранено")).toBeInTheDocument();
    expect(sent("POST", "/api/recipients/r1/reminders")).toHaveLength(1);
    expect(sent("PATCH", "/api/reminders/new1")).toHaveLength(1);
    expect(sent("POST", "/api/reminders/new1/photo")).toHaveLength(2);
  });

  it("приостановить и удалить с подтверждением", async () => {
    serve((request) => {
      const { pathname } = new URL(request.url);
      if (request.method === "PATCH" && pathname === "/api/reminders/m1") {
        db.reminders = [{ ...REMINDER, active: false }];
        return json(db.reminders[0]);
      }
      if (request.method === "DELETE" && pathname === "/api/reminders/m1") {
        db.reminders = [];
        return new Response(null, { status: 204 });
      }
    });
    renderPage();
    const user = userEvent.setup();
    const card = await screen.findByRole("article", { name: "Утренние таблетки" });
    await user.click(within(card).getByRole("button", { name: "Приостановить" }));
    expect(await within(card).findByText("Приостановлено")).toBeInTheDocument();
    expect(await sent("PATCH", "/api/reminders/m1")[0]?.json()).toEqual({ active: false });
    expect(within(card).getByRole("button", { name: "Возобновить" })).toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "Удалить" }));
    const dialog = within(card).getByRole("group", { name: "Удалить напоминание «Утренние таблетки» вместе с историей отметок?" });
    expect(within(dialog).getByRole("button", { name: "Отмена" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    expect(await screen.findByText("Напоминание удалено")).toBeInTheDocument();
    expect(sent("DELETE", "/api/reminders/m1")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "+ Новое напоминание" })).toHaveFocus();
  });
});

class FakeRecorder {
  static isTypeSupported = (type: string) => type === "audio/webm;codecs=opus";
  state: "inactive" | "recording" = "inactive";
  readonly mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_stream: unknown, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? "";
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["voice"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

describe("запись голоса (ТЗ 8.7.1: до 20 с)", () => {
  const trackStop = vi.fn();
  const getUserMedia = vi.fn();
  beforeEach(() => {
    vi.useRealTimers();
    trackStop.mockReset();
    getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop: trackStop }] });
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
    vi.stubGlobal("MediaRecorder", FakeRecorder);
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("останавливается сама до 20 с и отдаёт запись, микрофон освобождается", async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    render(<VoiceNoteRecorder recording={null} currentUrl={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Записать" }));
    await act(async () => {});
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(screen.getByRole("status")).toHaveTextContent("Идёт запись: 0:00 из 0:20");
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole("status")).toHaveTextContent("Идёт запись: 0:10 из 0:20");
    expect(onChange).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(VOICE_RECORD_MS - 10_000));
    expect(VOICE_RECORD_MS).toBeLessThan(20_000);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0]?.[0] as Blob).type).toBe("audio/webm;codecs=opus");
    expect(trackStop).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Записать" })).toBeInTheDocument();
  });

  it("нет разрешения на микрофон или записи в браузере — понятное сообщение", async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    const { unmount } = render(<VoiceNoteRecorder recording={null} currentUrl={null} onChange={vi.fn()} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Записать" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Нет доступа к микрофону");
    unmount();
    vi.stubGlobal("MediaRecorder", undefined);
    render(<VoiceNoteRecorder recording={null} currentUrl={null} onChange={vi.fn()} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Записать" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Этот браузер не умеет записывать звук");
  });

  it("запись загружается после сохранения; если сервер не может обработать звук — так и пишем", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    serve(async (request) => {
      const { pathname } = new URL(request.url);
      if (request.method === "PATCH" && pathname === "/api/reminders/m1") return json(REMINDER);
      if (pathname === "/api/reminders/m1/voice") return json({ code: "MEDIA_UNAVAILABLE", detail: "Audio processing is not available" }, 503);
    });
    renderPage();
    const user = userEvent.setup();
    const card = await screen.findByRole("article", { name: "Утренние таблетки" });
    await user.click(within(card).getByRole("button", { name: "Изменить" }));
    expect(screen.getByRole("heading", { name: "Изменить напоминание" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Препарат 1" })).toHaveValue("Амлодипин");
    await user.click(screen.getByRole("button", { name: "Записать" }));
    await user.click(await screen.findByRole("button", { name: "Остановить" }));
    expect(screen.getByText("Новая запись загрузится при сохранении")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText(/голосовое сообщение не загрузилось: сервер сейчас не может обработать звук\./)).toBeInTheDocument();
    const [upload] = sent("POST", "/api/reminders/m1/voice");
    expect(upload?.headers.get("Content-Type")).toMatch(/^multipart\/form-data; boundary=/);
    expect(appended()).toEqual([["file", "voice.webm"]]);
  });
});
