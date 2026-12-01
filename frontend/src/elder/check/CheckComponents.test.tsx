import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { playPhrase } from "@/lib/voice";

import { AssistedGate } from "./AssistedGate";
import { OrientationTest } from "./OrientationTest";
import { RecallChoose, RecallMemorize } from "./RecallGame";
import { MEMORIZE_MS, recallSet } from "./recall";
import { WellbeingCheck } from "./WellbeingCheck";

vi.mock("@/lib/voice", () => ({ playPhrase: vi.fn(() => Promise.resolve(true)), stopSpeech: vi.fn() }));

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(async () => {
  await i18n.changeLanguage("ru");
});
afterEach(() => vi.useRealTimers());

describe("самочувствие (ТЗ 8.22)", () => {
  it("ежедневно — один вопрос", () => {
    const onDone = vi.fn();
    render(<WellbeingCheck mode="daily" wearsGlasses hearingAid onDone={onDone} />);
    click(/Плохо/);
    expect(onDone).toHaveBeenCalledWith({ feeling: "bad" });
  });

  it("перед проверкой: сон, очки по профилю («Наденьте» → «Надел(а)»), без вопроса про аппарат", () => {
    const onDone = vi.fn();
    render(<WellbeingCheck mode="screening" wearsGlasses hearingAid={false} onDone={onDone} />);
    click(/Хорошо/);
    expect(screen.getByRole("heading", { name: "Хорошо спали ночью?" })).toBeInTheDocument();
    click("Да");
    expect(screen.getByRole("heading", { name: "Очки надеты?" })).toBeInTheDocument();
    click("Нет");
    expect(screen.getByRole("heading", { name: "Наденьте, пожалуйста, очки" })).toBeInTheDocument();
    click("Надел(а)");
    expect(onDone).toHaveBeenCalledWith({ feeling: "good", slept_well: true, glasses: true });
  });

  it("«Плохо» перед проверкой — предложение перенести", () => {
    const onDone = vi.fn();
    const onPostpone = vi.fn();
    const { unmount } = render(<WellbeingCheck mode="screening" wearsGlasses={false} hearingAid={false} onDone={onDone} onPostpone={onPostpone} />);
    click(/Плохо/);
    click("Нет");
    expect(screen.getByRole("heading", { name: "Перенесём проверку на другой день?" })).toBeInTheDocument();
    click("Да, потом");
    expect(onPostpone).toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    unmount();
    render(<WellbeingCheck mode="screening" wearsGlasses={false} hearingAid={false} onDone={onDone} onPostpone={onPostpone} />);
    click(/Плохо/);
    click("Да");
    click("Всё равно пройти");
    expect(onDone).toHaveBeenCalledWith({ feeling: "bad", slept_well: true });
  });
});

describe("«Рядом есть родственник?» (ТЗ 8.5)", () => {
  function show(kind: "daily" | "screening", onChoose = vi.fn()) {
    const router = createMemoryRouter([{ path: "/", element: <AssistedGate kind={kind} onChoose={onChoose} /> }]);
    render(<RouterProvider router={router} />);
    return onChoose;
  }

  it("занятия можно пройти и самому", () => {
    const onChoose = show("daily");
    click("Пройти самому");
    expect(onChoose).toHaveBeenCalledWith(false);
  });

  it("проверка без родственника недоступна", () => {
    const onChoose = show("screening");
    expect(screen.queryByRole("button", { name: "Пройти самому" })).not.toBeInTheDocument();
    click("Я рядом и помогаю");
    expect(onChoose).toHaveBeenCalledWith(true);
  });
});

it("показывает три крупные картинки 8 секунд и озвучивает инструкцию один раз в StrictMode", () => {
  vi.useFakeTimers();
  vi.mocked(playPhrase).mockClear();
  const onDone = vi.fn();
  render(<StrictMode><RecallMemorize set={recallSet(0)} onDone={onDone} /></StrictMode>);
  expect(screen.getAllByRole("img")).toHaveLength(3);
  for (const picture of screen.getAllByRole("img")) expect(picture.parentElement).toHaveClass("text-[6rem]");
  act(() => vi.advanceTimersByTime(MEMORIZE_MS - 1));
  expect(playPhrase).toHaveBeenCalledTimes(1);
  expect(playPhrase).toHaveBeenLastCalledWith("recall_encode", expect.any(String), "ru", { preferSpeech: true });
  expect(onDone).not.toHaveBeenCalled();
  click("Повторить");
  expect(playPhrase).toHaveBeenCalledTimes(2);
  act(() => vi.advanceTimersByTime(1));
  expect(onDone).toHaveBeenCalledTimes(1);
});

describe("вспоминание картинок (ТЗ 8.2)", () => {
  it("«Готово» активна только при 3 выбранных; больше 3 не выбрать", () => {
    const set = recallSet(0);
    const onDone = vi.fn();
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAt = new Date("2026-12-01T11:00:00Z");
    const finishedAt = new Date("2026-12-01T11:00:05Z");
    vi.setSystemTime(startedAt);
    render(<RecallChoose set={set} onDone={onDone} />);
    const ready = screen.getByRole("button", { name: "Готово" });
    expect(ready).toBeDisabled();
    click(set.targets[0]);
    click(set.targets[1]);
    expect(ready).toBeDisabled();
    click(set.distractors[0]!);
    expect(ready).toBeEnabled();
    click(set.distractors[1]!); // четвёртая не выбирается
    expect(screen.getByRole("button", { name: set.distractors[1]! })).toHaveAttribute("aria-pressed", "false");
    vi.setSystemTime(finishedAt);
    fireEvent.click(ready);
    expect(onDone).toHaveBeenCalledWith(
      expect.objectContaining({ hits: 2 }),
      { startedAt, finishedAt },
    );
  });
});

describe("ориентация (ТЗ 8.20)", () => {
  it("5 вопросов, балл по местному времени подопечного", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T03:30:00Z")); // вторник, 1 декабря 2026, 09:30 в Бишкеке
    const onDone = vi.fn();
    render(<OrientationTest timeZone="Asia/Bishkek" onDone={onDone} />);
    click("Начать");
    click("вторник");
    click("декабрь");
    click("2026");
    click(/Осень/); // 1 декабря — в допуске 14 дней от осени
    click("Утро");
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]![0]).toMatchObject({ score: 5, wrong: [] });
    expect(onDone.mock.calls[0]![0].answer_ms).toHaveLength(5);
  });

  it("оценивает каждый ответ в момент ответа и берёт варианты года по зоне подопечного", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T17:59:59Z")); // четверг, 23:59:59 в Бишкеке
    const onDone = vi.fn();
    render(<OrientationTest timeZone="Asia/Bishkek" onDone={onDone} />);
    click("Начать");
    click("четверг");
    vi.setSystemTime(new Date("2026-12-31T18:00:00Z"));
    click("январь");
    expect(screen.getByRole("heading", { name: "Какой сейчас год?" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "2029" })).toBeInTheDocument();
    click("2027");
    click("Зима");
    click("Ночь");
    expect(onDone).toHaveBeenCalledWith(
      { score: 5, wrong: [], answer_ms: expect.any(Array) },
      { startedAt: new Date("2026-12-31T17:59:59Z"), finishedAt: new Date("2026-12-31T18:00:00Z") },
    );
  });
});
