import type { ClockInput } from "./types";

/** Рисунок по штрихам (только неотменённые) — SVG в логических координатах холста. */
export function ClockDrawing({ input, className = "" }: { input: ClockInput; className?: string }) {
  const { width, height } = input.canvas;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={className} role="img" aria-hidden="true">
      <rect width={width} height={height} fill="#fff" />
      {input.strokes
        .filter((s) => !s.undone && s.points.length > 0)
        .map((s, i) => (
          <polyline
            key={i}
            points={s.points.map((p) => `${p[0]},${p[1]}`).join(" ")}
            fill="none"
            stroke="#111"
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
    </svg>
  );
}
