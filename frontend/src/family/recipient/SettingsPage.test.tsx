import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";
import { pairingFixture, recipientFixture } from "@/test/recipient";

import { SettingsPage } from "./SettingsPage";

const base = `/api/recipients/${recipientFixture.id}`;
const self = { user_id: "self", full_name: "Эрмек", role: "owner", relation: "сын", created_at: recipientFixture.created_at } as const;
const otherOwner = { ...self, user_id: "owner-2", full_name: "Айгуль" };
const member = { ...self, user_id: "member-1", full_name: "Алия", role: "member", relation: "внучка" } as const;
const phone: Schemas["DeviceOut"] = { id: "old-phone", label: "Телефон Апы", created_at: recipientFixture.created_at, last_seen_at: null, fall_sensor: "unavailable" };

function renderSettings(
  recipient: Schemas["RecipientOut"] = recipientFixture,
  handle: (request: Request, path: string) => Response | Promise<Response> | undefined = () => undefined,
) {
  const fetcher = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname;
    const response = handle(request, path);
    if (response) return response;
    if (request.method === "GET") {
      if (path === base) return Response.json(recipient);
      if (path === `${base}/devices`) return Response.json([phone]);
      if (path === `${base}/members`) return Response.json([self, otherOwner, member]);
      if (path === "/api/me") return Response.json({ id: self.user_id });
    }
    throw new Error(`Unexpected request: ${request.method} ${path}`);
  });
  vi.stubGlobal("fetch", fetcher);
  const router = createMemoryRouter([
    { path: "/family/:rid/settings", element: <SettingsPage /> },
    { path: "/family", element: <h1>Список близких</h1> },
  ], { initialEntries: [`/family/${recipient.id}/settings`] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return fetcher;
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
});
afterEach(() => vi.unstubAllGlobals());

describe("настройки близкого", () => {
  it("участник видит круг, может редактировать профиль и отключать телефон, но не управляет кругом или удалением", async () => {
    renderSettings({ ...recipientFixture, role: "member" });
    expect(await screen.findByText("Алия")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Удалить из круга" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Пригласить родственника" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Опасная зона" })).toBeNull();
    expect(screen.getByRole("button", { name: "Сохранить профиль" })).toBeEnabled();
    expect(await screen.findByRole("button", { name: "Отключить" })).toBeEnabled();
  });

  it("владелец может удалить только другого участника после получения собственного id", async () => {
    let failedMe = true;
    let removed = false;
    const fetcher = renderSettings(recipientFixture, (request, path) => {
      if (path === "/api/me" && failedMe) return Response.json({}, { status: 503 });
      if (path === `${base}/members`) return Response.json(removed
        ? [{ ...self, role: "member" }, otherOwner]
        : [{ ...self, role: "member" }, otherOwner, member]);
      if (request.method === "DELETE" && path === `${base}/members/${member.user_id}`) {
        removed = true;
        return new Response(null, { status: 204 });
      }
    });
    const user = userEvent.setup();
    const circle = within(await screen.findByRole("region", { name: "Круг заботы" }));
    await circle.findByText("Алия");
    expect(circle.queryByRole("button", { name: "Удалить из круга" })).toBeNull();
    failedMe = false;
    await user.click(await circle.findByRole("button", { name: "Повторить" }));
    const remove = await circle.findByRole("button", { name: "Удалить из круга" });
    expect(within(remove.closest("li")!).getByText("Алия")).toBeInTheDocument();
    await user.click(remove);
    const confirm = circle.getByRole("group", { name: "Удалить Алия из круга заботы?" });
    expect(within(confirm).getByRole("button", { name: "Отмена" })).toHaveFocus();
    expect(fetcher.mock.calls.some(([request]) => request.method === "DELETE")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "Удалить из круга" }));
    expect(await circle.findByRole("button", { name: "Пригласить родственника" })).toBeInTheDocument();
    await vi.waitFor(() => expect(circle.queryByText("Алия")).toBeNull());
    expect(circle.queryByRole("button", { name: "Удалить из круга" })).toBeNull();
  });

  it("подтверждает отключение телефона, восстанавливает фокус при отмене и даёт повторить после ошибки", async () => {
    let attempts = 0;
    renderSettings(recipientFixture, (request, path) => {
      if (request.method === "DELETE" && path === `${base}/devices/${phone.id}`) {
        return ++attempts === 1 ? Promise.reject(new TypeError("offline")) : new Response(null, { status: 204 });
      }
      if (path === `${base}/devices` && attempts === 2) return Response.json([]);
    });
    const user = userEvent.setup();
    const devices = within(await screen.findByRole("region", { name: "Телефоны" }));
    const disconnect = await devices.findByRole("button", { name: "Отключить" });
    await user.click(disconnect);
    expect(devices.getByRole("button", { name: "Отмена" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(disconnect).toHaveFocus();
    expect(attempts).toBe(0);

    await user.click(disconnect);
    const confirm = within(devices.getByRole("group", { name: /Отключить этот телефон/ }));
    await user.click(confirm.getByRole("button", { name: "Отключить" }));
    expect(await confirm.findByRole("alert")).toBeInTheDocument();
    expect(devices.getByText("Телефон Апы")).toBeInTheDocument();
    expect(devices.getByText("Датчик падений недоступен на этом телефоне")).toBeInTheDocument();
    await user.click(confirm.getByRole("button", { name: "Отключить" }));
    expect(await devices.findByText("Телефон близкого ещё не подключён")).toBeInTheDocument();
    expect(devices.getByRole("heading", { name: "Телефоны" })).toHaveFocus();
  });

  it("распознаёт новый телефон при неизменном числе устройств", async () => {
    let codeIssued = false;
    renderSettings(recipientFixture, (_request, path) => {
      if (path === `${base}/pairing-code`) {
        codeIssued = true;
        return Response.json(pairingFixture(), { status: 201 });
      }
      if (path === `${base}/devices` && codeIssued) {
        return Response.json([{ ...phone, id: "new-phone", label: "Новый телефон" }]);
      }
    });
    const user = userEvent.setup();
    expect(await screen.findByText("Телефон Апы")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Показать код" }));
    expect(await screen.findByText("Телефон подключён")).toBeInTheDocument();
    expect(await screen.findByText("Новый телефон")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Новый код" })).toBeEnabled();
  });

  it("показывает срок приглашения, обрабатывает ошибки выдачи и копирования", async () => {
    const url = "https://es.example/invite/example";
    let requests = 0;
    const expiresAt = new Date(Date.now() + 7 * 86400_000);
    const expires = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeStyle: "short", hourCycle: "h23" }).format(expiresAt);
    renderSettings(recipientFixture, (_request, path) => {
      if (path === `${base}/invites`) return ++requests === 1
        ? Response.json({}, { status: 503 })
        : Response.json({ url, expires_at: expiresAt.toISOString() }, { status: 201 });
    });
    const user = userEvent.setup();
    const clipboard = vi.spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"))
      .mockResolvedValueOnce(undefined);
    try {
      const invite = await screen.findByRole("button", { name: "Пригласить родственника" });
      await user.click(invite);
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await user.click(invite);
      const link = await screen.findByRole("textbox", { name: "Ссылка для приглашения" });
      expect(link).toHaveValue(url);
      expect(link).toHaveAccessibleDescription(`Действует до ${expires}, сработает один раз.`);
      await user.click(screen.getByRole("button", { name: "Скопировать" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось скопировать");
      await user.click(screen.getByRole("button", { name: "Скопировать" }));
      expect(await screen.findByText("Скопировано")).toBeInTheDocument();
      expect(clipboard).toHaveBeenCalledWith(url);
    } finally {
      clipboard.mockRestore();
    }
  });

  it("валидирует профиль, сохраняет точные старые годы и обновляет образование и режим", async () => {
    const patches: Schemas["RecipientPatch"][] = [];
    let data = recipientFixture;
    renderSettings(recipientFixture, (request, path) => {
      if (request.method === "PATCH" && path === base) {
        return request.json().then((body: Schemas["RecipientPatch"]) => {
          patches.push(body);
          data = { ...data, ...body };
          return Response.json(data);
        });
      }
    });
    const user = userEvent.setup();
    const profile = within(await screen.findByRole("region", { name: "Профиль" }));
    const name = profile.getByRole("textbox", { name: "Полное имя" });
    const save = profile.getByRole("button", { name: "Сохранить профиль" });
    expect(profile.getByRole("radio", { name: "5–9 лет" })).toBeChecked();
    await user.clear(name);
    await user.click(save);
    expect(name).toHaveAccessibleDescription(/Заполните это поле/);
    expect(name).toHaveFocus();
    expect(patches).toHaveLength(0);
    await user.type(name, "Бурул Асанова");
    await user.click(save);
    await profile.findByText("Сохранено");
    expect(patches[0]).not.toHaveProperty("education_years");
    expect(data.education_years).toBe(5);

    await user.click(profile.getByRole("radio", { name: "1–4 года" }));
    expect(profile.queryByText("Сохранено")).toBeNull();
    await user.click(save);
    await profile.findByText("Сохранено");
    expect(data.education_years).toBe(3);
    const education = within(profile.getByRole("group", { name: "Сколько лет учился(ась)" }));
    await user.click(education.getByRole("radio", { name: "Не знаю" }));
    await user.click(save);
    await profile.findByText("Сохранено");
    expect(data.education_years).toBeNull();

    const support = within(screen.getByRole("region", { name: "Режим поддержки" }));
    expect(support.getByRole("button", { name: "Сменить режим" })).toBeDisabled();
    await user.click(support.getByRole("radio", { name: "Под присмотром" }));
    await user.click(support.getByRole("button", { name: "Сменить режим" }));
    expect(await support.findByText(/Сейчас: Под присмотром/)).toBeInTheDocument();
    expect(patches[3]).toEqual({ support_level: "supervised" });
  });

  it("удаление требует имени без учёта регистра и пробелов, обрабатывает ошибку и возвращает в список", async () => {
    let attempts = 0;
    renderSettings({ ...recipientFixture, display_name: "Апа Бурул" }, (request, path) => {
      if (path === base && request.method === "DELETE") return ++attempts === 1
        ? Response.json({}, { status: 503 })
        : new Response(null, { status: 204 });
    });
    const user = userEvent.setup();
    const confirmation = await screen.findByRole("textbox", { name: "Чтобы подтвердить, введите «Апа Бурул»" });
    const remove = screen.getByRole("button", { name: "Удалить навсегда" });
    expect(remove).toBeDisabled();
    await user.type(confirmation, "Апа");
    expect(remove).toBeDisabled();
    await user.clear(confirmation);
    await user.type(confirmation, "  аПа   бУруЛ  ");
    await user.click(remove);
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось удалить");
    await user.click(remove);
    expect(await screen.findByRole("heading", { name: "Список близких" })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });
});
