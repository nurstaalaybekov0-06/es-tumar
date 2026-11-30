import type { ClockInput } from "./types";

/** Рисунок по штрихам (только неотменённые) — SVG в логических координатах холста. */
export function ClockDrawing({ input, className = "" }: { input: ClockInput; className?: string }) {
  const { width, height } = input.canvas;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={`bg-paper ${className}`} aria-hidden="true">
      {input.strokes.map((stroke, index) => {
        const first = stroke.points[0];
        if (stroke.undone || !first) return null;
        if (stroke.points.length === 1) {
          return <circle key={index} cx={first[0]} cy={first[1]} r={1.5} className="fill-ink" />;
        }
        return (
          <polyline
            key={index}
            points={stroke.points.map(([x, y]) => `${x},${y}`).join(" ")}
            className="fill-none stroke-ink"
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        );
      })}
    </svg>
  );
}
