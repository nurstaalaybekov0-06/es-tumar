import "@/i18n";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import input from "@/test/fixtures/clock-input.json";
import lowEducation from "@/test/fixtures/clock-score-low-education.json";
import score from "@/test/fixtures/clock-score.json";

import type { ClockScore } from "./api";
import { ClockDrawing } from "./ClockDrawing";
import { ClockResult } from "./ClockResult";
import type { ClockInput } from "./types";

function renderResult(result: unknown, devTools = false, drawing: unknown = input) {
  const onAgain = vi.fn();
  const onCreateAccount = vi.fn();
  render(
    <ClockResult
      input={drawing as ClockInput}
      result={result as ClockScore}
      onAgain={onAgain}
      onCreateAccount={onCreateAccount}
      devTools={devTools}
    />,
  );
  return { onAgain, onCreateAccount };
}

describe("ClockResult (ТЗ 7.1)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("балл, подбаллы, уровень, находки, процесс, дисклеймер", () => {
    renderResult(score);
    expect(screen.getByTestId("clock-total")).toHaveTextContent("8 из 10");
    expect(screen.getByText("Круг").parentElement).toHaveTextContent("2 из 2");
    expect(screen.getByText("Цифры").parentElement).toHaveTextContent("2 из 4");
    expect(screen.getByText("Стрелки").parentElement).toHaveTextContent("4 из 4");
    expect(screen.getByTestId("clock-level")).toHaveTextContent("Есть небольшие неточности");
    expect(screen.getByText("Результат зависит от образования")).toBeInTheDocument();
    expect(screen.getByText("Не хватает цифр 4 и 9")).toBeInTheDocument();
    expect(screen.getByText(/Исправлений: 1/)).toBeInTheDocument();
    expect(screen.getByText(/не медицинское изделие и не ставит диагноз/)).toBeInTheDocument();
  });

  it("рисунок со слоем «что увидел ИИ» и повтором рисования (ТЗ 7.1, 8.1.9–8.1.10)", () => {
    renderResult(score);
    expect(screen.getByTestId("clock-overlay")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повтор рисования" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: /Шкала времени/ })).toBeInTheDocument();
  });

  it("старый результат без detected и отметок этапов сохраняет рисунок, балл и повтор", () => {
    renderResult({ ...score, detected: undefined }, false, { ...input, phases: undefined });
    expect(screen.getByTestId("clock-total")).toHaveTextContent("8 из 10");
    expect(screen.getByRole("img", { name: "Рисунок часов" }).querySelector("polyline")).toBeInTheDocument();
    expect(screen.queryByTestId("clock-overlay")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повтор рисования" })).toBeEnabled();
  });

  it("при образовании < 5 лет уровня нет — показан текст про образование", () => {
    renderResult(lowEducation);
    expect(screen.getByTestId("clock-level")).toHaveTextContent(/При небольшом опыте учёбы/);
    expect(screen.queryByText("Есть небольшие неточности")).not.toBeInTheDocument();
    expect(screen.getByTestId("clock-total")).toHaveTextContent("8 из 10");
  });

  it("кнопки: ещё раз, создать аккаунт; JSON — только в режиме разработчика", async () => {
    const user = userEvent.setup();
    const { onAgain, onCreateAccount } = renderResult(score);
    expect(screen.queryByRole("button", { name: "Скачать JSON рисунка" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Пройти ещё раз" }));
    await user.click(screen.getByRole("button", { name: "Следить за динамикой — создать аккаунт семьи" }));
    expect(onAgain).toHaveBeenCalledOnce();
    expect(onCreateAccount).toHaveBeenCalledOnce();
  });

  it("кнопка «Скачать JSON рисунка» при VITE_DEV_TOOLS сохраняет исходные данные ТЗ 8.1.3", async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:clock");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderResult(score, true);
    await user.click(screen.getByRole("button", { name: "Скачать JSON рисунка" }));
    const [blob] = createObjectURL.mock.calls[0]!;
    expect(blob.type).toBe("application/json");
    const json = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob);
    });
    expect(json).toBe(JSON.stringify(input));
    expect(click.mock.contexts[0]).toHaveAttribute("download", expect.stringMatching(/^clock-.*\.json$/));
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:clock"));
  });

  it("рисунок показывает одиночное касание и пропускает отменённые штрихи", () => {
    const drawing = input as ClockInput;
    const stroke = drawing.strokes[0]!;
    const { container } = render(<ClockDrawing input={{
      ...drawing,
      strokes: [
        { ...stroke, undone: false, points: [[12, 34, 0, 0.5]] },
        { ...stroke, undone: true, points: [[56, 78, 0, 0.5]] },
      ],
    }} />);
    expect(container.querySelector("circle[cx='12'][cy='34']")).toBeInTheDocument();
    expect(container.querySelectorAll("circle")).toHaveLength(1);
  });

  it("на экране нет запрещённых формулировок (ТЗ 11.4)", () => {
    renderResult(score);
    const text = (document.body.textContent ?? "").toLowerCase();
    for (const word of ["деменц", "альцгеймер", "болезн"]) expect(text).not.toContain(word);
  });
});
