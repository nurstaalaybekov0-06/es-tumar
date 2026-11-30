import { render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";

import { HomeScreen } from "../ElderHome";

const ME: Schemas["DeviceMe"] = {
  id: "r1",
  display_name: "Апа",
  locale: "ru",
  grammatical_gender: "f",
  timezone: "Asia/Bishkek",
  home_address: null,
  home_lat: null,
  home_lng: null,
  support_level: "independent",
  wears_glasses: false,
  hearing_aid: false,
  show_results_to_elder: false,
  checkin_enabled: false,
  checkin_deadline: "11:00:00",
  checked_in_today: false,
  fall_detection_enabled: false,
  consent_given: true,
  test_due: false,
};

function show(over: Partial<Schemas["DeviceMe"]>) {
  const router = createMemoryRouter([{ path: "/app", element: <HomeScreen me={{ ...ME, ...over }} /> }], { initialEntries: ["/app"] });
  render(<RouterProvider router={router} />);
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T03:05:00Z")); // 09:05 утра в Бишкеке
  return () => vi.useRealTimers();
});

const tiles = () => within(screen.queryByRole("navigation") ?? document.createElement("nav")).queryAllByRole("link");

describe("главный экран пожилого по режимам (ТЗ 5.2, 8.16)", () => {
  it("«Самостоятельно»: время, дата, часть суток, приветствие, 4 плитки, «Помощь», язык", () => {
    show({ support_level: "independent" });
    expect(screen.getByTestId("elder-time")).toHaveTextContent("09:05");
    expect(screen.getByTestId("elder-time")).toHaveClass("text-elder-time");
    expect(screen.getByText("понедельник, 30 ноября")).toBeInTheDocument();
    expect(screen.getByText("Сейчас утро")).toBeInTheDocument();
    expect(screen.getByText("Здравствуйте, Апа!")).toBeInTheDocument();
    expect(tiles().map((a) => a.textContent)).toEqual(["Занятия", "Кто это?", "Позвонить", "Мой дом"]);
    for (const tile of tiles()) expect(tile).toHaveClass("min-h-tile");
    const help = screen.getByRole("link", { name: "Помощь" });
    expect(help).toHaveClass("bg-danger", "min-h-control-lg", "w-full");
    expect(screen.getByRole("group", { name: "Язык" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Домой" })).not.toBeInTheDocument(); // на главном «Домой» не нужен
  });

  it("«Самостоятельно» с test_due — баннер проверки", () => {
    show({ support_level: "independent", test_due: true });
    expect(screen.getByRole("link", { name: /Пора пройти проверку/ })).toHaveAttribute("href", "/app/check");
  });

  it("«С поддержкой»: время и дата, 4 плитки и «Помощь», без баннера проверки", () => {
    show({ support_level: "supported", test_due: true });
    expect(screen.getByText("понедельник, 30 ноября")).toBeInTheDocument();
    expect(tiles()).toHaveLength(4);
    expect(screen.queryByText(/Пора пройти проверку/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Помощь" })).toBeInTheDocument();
  });

  it("«Под присмотром»: «Простой экран» — очень крупное время, две огромные кнопки, без плиток", () => {
    show({ support_level: "supervised", test_due: true });
    expect(screen.getByTestId("elder-time")).toHaveClass("text-elder-hero");
    expect(screen.getByText("Сейчас утро")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Позвонить родным" })).toHaveClass("min-h-control-xl");
    expect(screen.getByRole("link", { name: "Помощь" })).toHaveClass("min-h-control-xl", "bg-danger");
    expect(screen.queryByText(/Пора пройти проверку/)).not.toBeInTheDocument();
  });

  it("кыргызский интерфейс — дата и подписи на кыргызском", async () => {
    await i18n.changeLanguage("ky");
    show({ support_level: "independent" });
    expect(screen.getByText("Азыр эртең менен")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Жардам" })).toBeInTheDocument();
  });
});
