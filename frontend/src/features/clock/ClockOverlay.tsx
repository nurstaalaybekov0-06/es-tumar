import type { ClockScore } from "./api";
import type { OverlayLayer } from "./config";

export type Detected = ClockScore["detected"];

const C = {
  muted: "var(--color-ink-muted)",
  lake: "var(--color-lake)",
  ok: "var(--color-primary)",
  shifted: "var(--color-level-notable-fg)",
  wrong: "var(--color-danger)",
};

function polar(cx: number, cy: number, angle: number, r: number): [number, number] {
  const a = (angle * Math.PI) / 180;
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
}

/** Пять слоёв разбора в логических координатах исходных штрихов (ТЗ 8.1.9). */
export function ClockOverlay({ detected, layers }: { detected: Detected; layers: Record<OverlayLayer, boolean> }) {
  const { cx, cy, r, fitted } = detected.circle;
  const expected = Array.isArray(detected.expected_positions) ? detected.expected_positions : [];
  return (
    <g data-testid="clock-overlay">
      {layers.circle && fitted !== false && (
        <circle data-layer="circle" cx={cx} cy={cy} r={r} fill="none" stroke={C.lake} strokeWidth={2} strokeDasharray="7 6" />
      )}
      {layers.expected && (
        <g data-layer="expected">
          {expected.map(({ n, x, y }) => <circle key={n} cx={x} cy={y} r={3} fill={C.muted} />)}
        </g>
      )}
      {layers.numbers && (
        <g data-layer="numbers">
          {Array.isArray(detected.numbers) && detected.numbers.map((n, i) => (
            <circle key={i} cx={n.cx} cy={n.cy} r={15} fill="none" stroke={n.status === "ok" ? C.ok : C.shifted} strokeWidth={2.5} />
          ))}
          {Array.isArray(detected.unrecognized) && detected.unrecognized.map(({ bbox: [x0, y0, x1, y1] }, i) => {
            if (x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined) return null;
            return <rect key={i} x={x0 - 4} y={y0 - 4} width={x1 - x0 + 8} height={y1 - y0 + 8} rx={4} fill="none" stroke={C.wrong} strokeWidth={2.5} />;
          })}
        </g>
      )}
      {layers.missing && (
        <g data-layer="missing">
          {Array.isArray(detected.missing) && detected.missing.map((n) => {
            const pos = expected.find((e) => e.n === n);
            return pos && (
              <text key={n} x={pos.x} y={pos.y} textAnchor="middle" dominantBaseline="central" className="text-overlay-missing font-bold" fill={C.wrong}>
                {n}?
              </text>
            );
          })}
        </g>
      )}
      {layers.hands && (
        <g data-layer="hands">
          {Array.isArray(detected.hands) && detected.hands.map((h, i) => {
            const target = h.target == null ? null : polar(cx, cy, h.target, h.length_r * r);
            return (
              <g key={i}>
                <line x1={h.x1} y1={h.y1} x2={h.x2} y2={h.y2} stroke={C.lake} strokeWidth={4} strokeLinecap="round" opacity={0.7} />
                {target && (
                  <line x1={cx} y1={cy} x2={target[0]} y2={target[1]} stroke={C.ok} strokeWidth={2.5} strokeDasharray="6 5" />
                )}
                <text x={h.x2 + (h.x2 >= cx ? 8 : -8)} y={h.y2 - 6} textAnchor={h.x2 >= cx ? "start" : "end"} className="text-overlay-angle font-semibold" fill={C.lake}>
                  {Math.round(h.angle)}°
                </text>
              </g>
            );
          })}
        </g>
      )}
    </g>
  );
}
