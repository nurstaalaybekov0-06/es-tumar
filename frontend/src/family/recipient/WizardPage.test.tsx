import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { pairingFixture, recipientFixture } from "@/test/recipient";

import { WizardPage } from "./WizardPage";

function renderWizard() {
  const router = createMemoryRouter([
    { path: "/family", element: <h1>Список близких</h1> },
    { path: "/family/new", element: <WizardPage /> },
    { path: "/family/:rid", element: <h1>Обзор близкого</h1> },
  ], { initialEntries: ["/family", "/family/new"] });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
});
afterEach(() => vi.unstubAllGlobals());

async function openConsent(user: ReturnType<typeof userEvent.setup>, level: string, education: string) {
  await user.type(screen.getByLabelText("Полное имя"), "  Бурул Асанова  ");
  await user.type(screen.getByLabelText("Как обращаться"), "Апа");
  await user.click(screen.getByRole("button", { name: "Далее" }));
  const educationGroup = screen.getByRole("group", { name: "Сколько лет учился(ась)" });
  await user.click(within(educationGroup).getByRole("radio", { name: education }));
  await user.click(screen.getByRole("button", { name: "Далее" }));
  await user.click(screen.getByRole("radio", { name: level }));
  await user.click(screen.getByRole("button", { name: "Далее" }));
  await user.click(screen.getByRole("checkbox"));
  return screen.getByRole<HTMLButtonElement>("button", { name: "Сохранить и продолжить" });
}

describe("мастер «Добавить близкого» (ТЗ 6.1, задача 2.6)", () => {
  it("без имени и обращения дальше не пускает и показывает ошибки у полей", async () => {
    renderWizard();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Далее" }));
    expect(screen.getAllByText("Заполните это поле")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "Данные" })).toBeInTheDocument();
    expect(screen.getByLabelText("Полное имя")).toHaveFocus();
    expect(screen.getByLabelText("Полное имя")).toHaveAccessibleDescription(/Заполните это поле/);
  });

  it("неверный год рождения — ошибка у поля", async () => {
    renderWizard();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Полное имя"), "Бурул Асанова");
    await user.type(screen.getByLabelText("Как обращаться"), "Апа");
    await user.type(screen.getByLabelText("Год рождения"), "1850");
    await user.click(screen.getByRole("button", { name: "Далее" }));
    expect(screen.getByText("Год от 1900 до 2010")).toBeInTheDocument();
  });

  it("кнопка на шаге согласия неактивна без отметки", async () => {
    renderWizard();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Полное имя"), "Бурул Асанова");
    await user.type(screen.getByLabelText("Как обращаться"), "Апа");
    await user.click(screen.getByRole("button", { name: "Далее" }));

    expect(screen.getByRole("heading", { name: "О человеке" })).toHaveFocus();
    expect(screen.getByRole("heading", { name: "О человеке" })).toHaveAccessibleDescription(/Шаг 2 из 7/);
    await user.click(screen.getByRole("button", { name: "Далее" }));
    expect(screen.getByText("Заполните это поле")).toBeInTheDocument(); // образование не выбрано
    await user.click(screen.getByRole("radio", { name: "5–9 лет" }));
    await user.click(screen.getByRole("button", { name: "Далее" }));

    expect(screen.getByRole("heading", { name: "Режим поддержки" })).toHaveFocus();
    expect(screen.getByText("Не уверены? Выберите «С поддержкой», потом можно поменять.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Далее" }));
    expect(screen.getByRole("radio", { name: "Самостоятельно" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Самостоятельно" })).toHaveAccessibleDescription(/Заполните это поле/);
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "С поддержкой" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "С поддержкой" })).toHaveAccessibleDescription(/Упрощённый экран/);
    await user.click(screen.getByRole("button", { name: "Далее" }));

    expect(screen.getByRole("heading", { name: "Согласие" })).toBeInTheDocument();
    const create = screen.getByRole("button", { name: "Сохранить и продолжить" });
    expect(create).toBeDisabled();
    await user.click(screen.getByRole("checkbox"));
    expect(create).toBeEnabled();
    await user.click(screen.getByRole("checkbox"));
    expect(create).toBeDisabled();
  });

  it("можно вернуться назад, данные сохраняются", async () => {
    renderWizard();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Полное имя"), "Бурул Асанова");
    await user.type(screen.getByLabelText("Как обращаться"), "Апа");
    await user.click(screen.getByRole("button", { name: "Далее" }));
    await user.click(screen.getByRole("button", { name: "Назад" }));
    expect(screen.getByLabelText("Как обращаться")).toHaveValue("Апа");
  });

  it("один раз создаёт профиль с согласием, дожидается телефона и завершает все 7 шагов", async () => {
    const router = renderWizard();
    const user = userEvent.setup();
    let finishCreate!: (value: Response) => void;
    let finishPoll!: (value: Response) => void;
    const creating = new Promise<Response>((resolve) => { finishCreate = resolve; });
    const polling = new Promise<Response>((resolve) => { finishPoll = resolve; });
    const submitted: unknown[] = [];
    let devicesCalls = 0;
    const fetcher = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/recipients" && request.method === "POST") {
        submitted.push(await request.json());
        return creating;
      }
      if (path.endsWith("/pairing-code")) return Response.json(pairingFixture(), { status: 201 });
      if (path.endsWith("/devices")) return devicesCalls++ === 0 ? Response.json([]) : polling;
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal("fetch", fetcher);

    const save = await openConsent(user, "С поддержкой", "5–9 лет");
    const form = save.form!;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    await user.dblClick(save);
    expect(submitted).toEqual([{
      full_name: "Бурул Асанова", display_name: "Апа", birth_year: null, locale: "ky",
      grammatical_gender: null, education_years: 7, reads_writes: null, wears_glasses: false,
      hearing_aid: false, support_level: "supported", relation: null, consent: true,
    }]);
    expect(screen.getByRole("button", { name: "Назад" })).toBeDisabled();
    finishCreate(Response.json(recipientFixture, { status: 201 }));

    expect(await screen.findByRole("heading", { name: "Подключить телефон близкого" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Назад" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Подключу позже" })).toBeNull();
    fireEvent.submit(form);
    await user.click(screen.getByRole("button", { name: "Показать код" }));
    expect(await screen.findByRole("img", { name: "QR-код со ссылкой для подключения" })).toBeInTheDocument();
    expect(screen.getByText(/^048\s+216$/)).toBeInTheDocument();
    expect(screen.getByText("Ждём подключения…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Далее" })).toBeNull();

    finishPoll(Response.json([{ id: "phone-1" }]));
    await user.click(await screen.findByRole("button", { name: "Далее" }));
    expect(screen.getByRole("heading", { name: "Первый опросник для родственника" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Заполнить позже" }));
    expect(screen.getByRole("heading", { name: "Быстрая настройка" })).toHaveFocus();
    // Шаг 7: карточка «Если я потерялся» прямо в мастере, напоминание — ссылкой в кабинет.
    expect(screen.getByRole("heading", { name: "Карточка «Если я потерялся»" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Добавить первое напоминание" })).toHaveAttribute(
      "href", `/family/${recipientFixture.id}/reminders`,
    );
    await user.click(screen.getByRole("button", { name: "Перейти к близкому" }));
    expect(router.state.location.pathname).toBe(`/family/${recipientFixture.id}`);
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe("/family");
    expect(submitted).toHaveLength(1);
  });

  it("после сетевой ошибки повторяет создание, хранит неизвестное образование и разрешает пропустить телефон под присмотром", async () => {
    renderWizard();
    const user = userEvent.setup();
    const fetcher = vi.fn<(request: Request) => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(Response.json(recipientFixture, { status: 201 }));
    vi.stubGlobal("fetch", fetcher);
    const save = await openConsent(user, "Под присмотром", "Не знаю");
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось сохранить");
    expect(save).toBeEnabled();
    await user.click(save);
    await user.click(await screen.findByRole("button", { name: "Подключу позже" }));
    expect(screen.getByRole("heading", { name: "Первый опросник для родственника" })).toHaveFocus();
    expect(fetcher.mock.calls).toHaveLength(2);
    expect(await fetcher.mock.calls[1]?.[0].json()).toMatchObject({
      education_years: null, support_level: "supervised", consent: true,
    });
  });

  it("на шаге 6 сохраняет исходный опросник для нового подопечного и переходит к шагу 7", async () => {
    renderWizard();
    const fetcher = vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/recipients") return Response.json(recipientFixture, { status: 201 });
      if (path === `/api/recipients/${recipientFixture.id}/questionnaires`) return Response.json({ id: "q1", valid: true }, { status: 201 });
      throw new Error(`Unexpected request: ${path}`);
    });
    vi.stubGlobal("fetch", fetcher);
    const user = userEvent.setup();
    await user.click(await openConsent(user, "Под присмотром", "Не знаю"));
    await user.click(await screen.findByRole("button", { name: "Подключу позже" }));
    await user.click(screen.getByRole("button", { name: "Заполнить опросник" }));
    expect(screen.getByRole("heading", { name: "Первый опросник для родственника" })).toHaveFocus();
    await user.click(screen.getByRole("checkbox", { name: "Я знаю Апа больше 10 лет" }));
    for (const group of screen.getAllByRole("group")) {
      await user.click(within(group).getByRole("radio", { name: "Почти не изменилось" }));
    }
    await user.click(screen.getByRole("button", { name: "Сохранить ответы" }));
    expect(await screen.findByRole("heading", { name: "Быстрая настройка" })).toHaveFocus();
    expect(await fetcher.mock.calls[1]?.[0].json()).toMatchObject({ kind: "iqcode16", knows_10_years: true });
  });
});
