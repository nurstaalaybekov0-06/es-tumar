import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";

import { GameRunner } from "./GameRunner";
import { PairsGame } from "./PairsGame";
import { TrailGame } from "./TrailGame";

vi.mock("@/lib/voice", () => ({ playPhrase: vi.fn(() => Promise.resolve(true)), stopSpeech: vi.fn() }));

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("игры пожилого: интерфейс (ТЗ 8.4)", () => {
  it("«Соедини по порядку»: неверный тап — ошибка, по порядку — готово, метрики с layout_id", () => {
    const onFinish = vi.fn();
    render(<TrailGame practice layoutId={3} onFinish={onFinish} />);
    const circle = (n: number) => screen.getByRole("button", { name: `Круг ${n}` });
    fireEvent.click(circle(2));
    for (const n of [1, 2, 3, 4]) fireEvent.click(circle(n));
    act(() => vi.advanceTimersByTime(700));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish.mock.calls[0]![0].metrics).toMatchObject({ errors: 1, layout_id: 3 });
  });

  it("«Найди пару» (тренировка из 4 карточек): найти обе пары", () => {
    const onFinish = vi.fn();
    render(<PairsGame practice onFinish={onFinish} />);
    const cards = screen.getAllByRole("button");
    expect(cards).toHaveLength(4);
    // в тренировке колода [A, B, A, B]
    fireEvent.click(cards[0]!);
    fireEvent.click(cards[2]!);
    fireEvent.click(cards[1]!);
    fireEvent.click(cards[3]!);
    act(() => vi.advanceTimersByTime(800));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish.mock.calls[0]![0].metrics).toMatchObject({ moves: 6, perseverative_errors: 0 });
  });

  it("вступление → тренировка (не уходит в onFinish) → настоящая попытка", () => {
    const onFinish = vi.fn();
    render(<GameRunner game="trail" layoutId={0} onFinish={onFinish} />);
    expect(screen.getByText(/Нажимайте на круги по порядку/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Потренироваться" }));
    expect(screen.getByText("Тренировка не записывается")).toBeInTheDocument();
    for (const n of [1, 2, 3, 4]) fireEvent.click(screen.getByRole("button", { name: `Круг ${n}` }));
    act(() => vi.advanceTimersByTime(700));
    expect(onFinish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Теперь по-настоящему" }));
    expect(screen.getAllByRole("button", { name: /^Круг / })).toHaveLength(12);
  });
});
