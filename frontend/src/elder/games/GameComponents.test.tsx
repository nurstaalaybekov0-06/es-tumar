import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { playPhrase, stopSpeech } from "@/lib/voice";

import { GameRunner } from "./GameRunner";
import { PairsGame } from "./PairsGame";
import { SequenceGame } from "./SequenceGame";
import { playTone, unlockTone } from "./tone";
import { TrailGame } from "./TrailGame";

vi.mock("@/lib/voice", () => ({ playPhrase: vi.fn(() => Promise.resolve(true)), stopSpeech: vi.fn() }));
vi.mock("./tone", () => ({ playTone: vi.fn(), unlockTone: vi.fn() }));

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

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
    for (let n = 1; n <= 12; n += 1) {
      advance(100);
      fireEvent.click(screen.getByRole("button", { name: `Круг ${n}` }));
    }
    expect(onFinish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      metrics: { errors: 0, layout_id: 0, mean_inter_tap_ms: 100, duration_ms: 1200 },
    }));
  });

  it("Sequence: 700/300 мс, тапы во время показа и второй клик двойного тапа игнорируются", () => {
    const onFinish = vi.fn();
    render(<SequenceGame practice onFinish={onFinish} />);
    const tile = (n: number) => screen.getByRole("button", { name: `Плитка ${n}` });
    const lit = (n: number) => screen.queryByText(`Загорелась плитка ${n}`);
    advance(600);
    const first = vi.mocked(playTone).mock.calls[0]![0] + 1;
    expect(lit(first)).toBeInTheDocument();
    expect(tile(first)).toBeDisabled();
    fireEvent.click(tile(first));
    advance(699);
    expect(lit(first)).toBeInTheDocument();
    advance(1);
    expect(lit(first)).not.toBeInTheDocument();
    advance(299);
    expect(playTone).toHaveBeenCalledTimes(1);
    advance(1);
    const second = vi.mocked(playTone).mock.calls[1]![0] + 1;
    expect(lit(second)).toBeInTheDocument();
    advance(700);
    expect(lit(second)).not.toBeInTheDocument();
    advance(299);
    expect(tile(first)).toBeDisabled();
    advance(101);
    expect(tile(first)).toBeEnabled();

    fireEvent.click(tile(first));
    advance(150);
    fireEvent.click(tile(first));
    advance(200);
    fireEvent.click(tile(second));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      metrics: { span: 2, errors: 0, mean_inter_tap_ms: 350, duration_ms: 3050 },
    }));
    advance(3000);
    expect(playTone).toHaveBeenCalledTimes(2);
  });

  it("отмена показа Sequence останавливает тон и таймеры", () => {
    const stopTone = vi.fn();
    vi.mocked(playTone).mockReturnValueOnce(stopTone);
    const onFinish = vi.fn();
    const view = render(<SequenceGame onFinish={onFinish} />);
    advance(650);
    expect(playTone).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(stopTone).toHaveBeenCalledOnce();
    advance(3000);
    expect(playTone).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it("Pairs: несовпавшие остаются открыты 1000 мс, лишние тапы игнорируются", () => {
    const onFinish = vi.fn();
    const view = render(<PairsGame practice onFinish={onFinish} />);
    const [first, second, third] = screen.getAllByRole("button");
    fireEvent.click(first!);
    expect(first).toHaveAccessibleName(/^Карточка 1: [а-я]/i);
    fireEvent.click(first!);
    expect(first).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(second!);
    fireEvent.click(third!);
    expect(third).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Карточки закроются")).toBeInTheDocument();
    advance(999);
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "true");
    advance(1);
    expect(first).toHaveAccessibleName("Карточка 1");
    expect(second).toHaveAccessibleName("Карточка 2");

    fireEvent.click(first!);
    fireEvent.click(second!);
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it("Trail: неверный тап даёт × и вибрацию, финальный тап фиксирует время до смены часов", () => {
    const vibrate = vi.fn();
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { vibrate }));
    const onFinish = vi.fn();
    const startedAt = new Date();
    const view = render(<TrailGame practice layoutId={11} onFinish={onFinish} />);
    const circle = (n: number) => screen.getByRole("button", { name: `Круг ${n}` });
    advance(250);
    fireEvent.click(circle(2));
    expect(circle(2)).toHaveTextContent("×");
    expect(vibrate).toHaveBeenCalledWith(120);
    advance(400);
    expect(circle(2)).not.toHaveTextContent("×");
    for (const n of [1, 2, 3, 4]) {
      advance(100);
      fireEvent.click(circle(n));
      expect(circle(n)).toHaveAttribute("aria-disabled", "true");
      expect(circle(n)).toHaveTextContent("✓");
      fireEvent.click(circle(n));
      if (n === 2) vi.setSystemTime(startedAt.getTime() - 86_400_000);
    }
    expect(onFinish).toHaveBeenCalledExactlyOnceWith({
      startedAt,
      finishedAt: new Date(startedAt.getTime() + 1050),
      metrics: { errors: 1, layout_id: 1, mean_inter_tap_ms: 100, duration_ms: 1050 },
    });
    view.rerender(<TrailGame practice layoutId={11} onFinish={onFinish} />);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["sequence", "Сначала загорится", 1000],
    ["pairs", "Яблоко и груша закроются", 600],
    ["trail", "Нажмите 1", 700],
  ] as const)("анимация и запись инструкции %s", (game, caption, step) => {
    const onFinish = vi.fn();
    const view = render(<GameRunner game={game} onFinish={onFinish} />);
    expect(playPhrase).toHaveBeenCalledWith(`${game}_rules`, expect.any(String), "ru");
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    expect(playPhrase).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Пример" }));
    const figure = screen.getByText(new RegExp(caption)).closest("figure");
    const firstFrame = figure!.innerHTML;
    // Sequence: 700 мс показа и 300 мс паузы идут отдельными кадрами.
    if (game === "sequence") {
      advance(700);
      advance(step - 700);
    } else {
      advance(step);
    }
    expect(figure!.innerHTML).not.toBe(firstFrame);
    expect(onFinish).not.toHaveBeenCalled();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(stopSpeech).toHaveBeenCalled();
  });

  it("при смене игры начинает новое вступление и разблокирует тон по тапу", () => {
    const onFinish = vi.fn();
    const view = render(<GameRunner game="sequence" onFinish={onFinish} />);
    fireEvent.click(screen.getByRole("button", { name: "Потренироваться" }));
    expect(unlockTone).toHaveBeenCalledOnce();
    view.rerender(<GameRunner game="pairs" onFinish={onFinish} />);
    expect(screen.getByRole("heading", { name: "Найди пару" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Потренироваться" })).toBeInTheDocument();
    expect(playPhrase).toHaveBeenCalledWith("pairs_rules", expect.any(String), "ru");
    expect(onFinish).not.toHaveBeenCalled();
  });
});
