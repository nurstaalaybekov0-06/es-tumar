import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "@/i18n";

import { WizardPage } from "./WizardPage";

function renderWizard() {
  const router = createMemoryRouter([{ path: "/family/new", element: <WizardPage /> }], { initialEntries: ["/family/new"] });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
});

describe("мастер «Добавить близкого» (ТЗ 6.1, задача 2.6)", () => {
  it("без имени и обращения дальше не пускает и показывает ошибки у полей", async () => {
    renderWizard();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Далее" }));
    expect(screen.getAllByText("Заполните это поле")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "Данные" })).toBeInTheDocument();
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

    expect(screen.getByRole("heading", { name: "О человеке" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Далее" }));
    expect(screen.getByText("Заполните это поле")).toBeInTheDocument(); // образование не выбрано
    await user.click(screen.getByRole("radio", { name: "5–9 лет" }));
    await user.click(screen.getByRole("button", { name: "Далее" }));

    expect(screen.getByRole("heading", { name: "Режим поддержки" })).toBeInTheDocument();
    expect(screen.getByText("Не уверены? Выберите «С поддержкой», потом можно поменять.")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /С поддержкой/ }));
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
});
