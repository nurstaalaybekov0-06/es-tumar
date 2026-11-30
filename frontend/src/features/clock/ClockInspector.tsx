import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";

import type { ClockScore } from "./api";
import { advance, buildTimeline, REPLAY_SPEEDS, strokesAt, timeAtFraction, type ReplaySpeed } from "./replay";
import type { ClockInput } from "./types";

type Detected = ClockScore["detected"];
const LAYERS = ["circle", "expected", "numbers", "missing", "hands"] as const;
type Layer = (typeof LAYERS)[number];

// Цвета слоёв по ТЗ 8.1.9: круг и стрелки — синие, цели стрелок — зелёный пунктир, цифры на месте — зелёные,
// смещённые — оранжевые, лишние / нераспознанные и пропущенные — красные.
const C = {
  ink: "var(--color-ink)",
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

interface Props {
  input: ClockInput;
  detected: Detected;
  className?: string;
}

/** Рисунок с наложением «что увидел ИИ» (ТЗ 8.1.9) и повтором рисования (ТЗ 8.1.10). */
export function ClockInspector({ input, detected, className }: Props) {
  const { t } = useTranslation();
  const timeline = useMemo(() => buildTimeline(input), [input]);
  const [time, setTime] = useState(timeline.end);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  const [overlay, setOverlay] = useState(true);
  const [layers, setLayers] = useState<Record<Layer, boolean>>({
    circle: true,
    expected: true,
    numbers: true,
    missing: true,
    hands: true,
  });
  const frame = useRef<number | null>(null);

  // Повтор через requestAnimationFrame: время рисунка растёт со скоростью 1×/2×/4× и останавливается в конце.
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      setTime((prev) => {
        const next = advance(prev, dt, speed, timeline);
        if (next >= timeline.end) setPlaying(false);
        return next;
      });
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [playing, speed, timeline]);

  const strokes = strokesAt(input, time);
  const finished = time >= timeline.end;
  const showOverlay = overlay && finished && !playing;
  const { cx, cy, r } = detected.circle;
  const pct = timeline.duration > 0 ? ((time - timeline.start) / timeline.duration) * 100 : 100;

  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (finished) setTime(timeline.start);
    setPlaying(true);
  };

  const seek = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    setTime(timeAtFraction(timeline, (e.clientX - rect.left) / rect.width));
  };

  const { width, height } = input.canvas;
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full rounded-md bg-paper" role="img" aria-label={t("clock.inspect.drawingAlt")}>
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          {strokes.map((s, i) => (
            <polyline
              key={i}
              points={s.points.map(([x, y]) => `${x},${y}`).join(" ")}
              stroke={s.undone ? C.muted : C.ink}
              strokeWidth={s.undone ? 2 : 3}
              strokeDasharray={s.undone ? "4 5" : undefined}
              opacity={s.undone ? 0.45 : 1}
              data-undone={s.undone || undefined}
            />
          ))}
        </g>
        {showOverlay && (
          <g data-testid="clock-overlay">
            {layers.circle && <circle cx={cx} cy={cy} r={r} fill="none" stroke={C.lake} strokeWidth={2} strokeDasharray="7 6" />}
            {layers.expected &&
              detected.expected_positions.map((e) => <circle key={`e${e.n}`} cx={e.x} cy={e.y} r={3} fill={C.muted} />)}
            {layers.numbers && (
              <>
                {detected.numbers.map((n, i) => (
                  <circle key={`n${i}`} cx={n.cx} cy={n.cy} r={15} fill="none" stroke={n.status === "ok" ? C.ok : C.shifted} strokeWidth={2.5} />
                ))}
                {detected.unrecognized.map((u, i) => {
                  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = u.bbox;
                  return <rect key={`u${i}`} x={x0 - 4} y={y0 - 4} width={x1 - x0 + 8} height={y1 - y0 + 8} rx={4} fill="none" stroke={C.wrong} strokeWidth={2.5} />;
                })}
              </>
            )}
            {layers.missing &&
              detected.missing.map((n) => {
                const pos = detected.expected_positions.find((e) => e.n === n);
                return pos ? (
                  <text key={`m${n}`} x={pos.x} y={pos.y + 7} textAnchor="middle" fontSize={20} fontWeight={700} fill={C.wrong} opacity={0.75}>
                    {n}?
                  </text>
                ) : null;
              })}
            {layers.hands &&
              detected.hands.map((h, i) => {
                const target = h.target === null ? null : polar(cx, cy, h.target, h.length_r * r);
                return (
                  <g key={`h${i}`}>
                    {target && (
                      <line x1={cx} y1={cy} x2={target[0]} y2={target[1]} stroke={C.ok} strokeWidth={2.5} strokeDasharray="6 5" />
                    )}
                    <line x1={h.x1} y1={h.y1} x2={h.x2} y2={h.y2} stroke={C.lake} strokeWidth={4} strokeLinecap="round" opacity={0.7} />
                    <text x={h.x2 + (h.x2 >= cx ? 8 : -8)} y={h.y2 - 6} textAnchor={h.x2 >= cx ? "start" : "end"} fontSize={14} fill={C.lake} fontWeight={600}>
                      {Math.round(h.angle)}°
                    </text>
                  </g>
                );
              })}
          </g>
        )}
      </svg>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="neutral" onClick={togglePlay} aria-label={playing ? t("clock.inspect.pause") : t("clock.inspect.play")}>
            <span aria-hidden="true">{playing ? "⏸" : "▶"}</span>
            <span>{playing ? t("clock.inspect.pause") : t("clock.inspect.play")}</span>
          </Button>
          <div role="group" aria-label={t("clock.inspect.speedLabel")} className="inline-flex rounded-full border border-line bg-paper p-1">
            {REPLAY_SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={speed === s}
                onClick={() => setSpeed(s)}
                className={cn(
                  "min-h-10 min-w-12 rounded-full px-3 text-sm font-semibold transition-colors duration-150",
                  speed === s ? "bg-lake text-on-primary" : "text-ink hover:bg-lake-soft",
                )}
              >
                {s}×
              </button>
            ))}
          </div>
        </div>

        <div
          role="slider"
          tabIndex={0}
          aria-label={t("clock.inspect.timeline")}
          aria-valuemin={0}
          aria-valuemax={Math.round(timeline.duration / 1000)}
          aria-valuenow={Math.round((time - timeline.start) / 1000)}
          aria-valuetext={`${Math.round((time - timeline.start) / 1000)} с`}
          data-testid="replay-timeline"
          onClick={seek}
          onKeyDown={(e) => {
            const step = Math.max(1000, timeline.duration / 20);
            if (e.key === "ArrowRight") setTime((v) => Math.min(timeline.end, v + step));
            if (e.key === "ArrowLeft") setTime((v) => Math.max(timeline.start, v - step));
          }}
          className="relative h-8 w-full cursor-pointer overflow-hidden rounded-sm bg-sage"
        >
          {timeline.segments.map((s, i) => {
            const left = timeline.duration > 0 ? ((s.start - timeline.start) / timeline.duration) * 100 : 0;
            const w = timeline.duration > 0 ? ((s.end - s.start) / timeline.duration) * 100 : 0;
            const tone = s.kind === "ink" ? (s.undone ? "bg-lake/35" : "bg-lake") : s.long ? "bg-apricot" : "bg-line";
            return <span key={i} data-kind={s.kind} data-long={s.long || undefined} className={cn("absolute inset-y-1", tone)} style={{ left: `${left}%`, width: `${w}%` }} />;
          })}
          <span aria-hidden="true" className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${Math.min(100, Math.max(0, pct))}%` }} />
        </div>
        <p className="text-sm text-ink-muted">{t("clock.inspect.timelineHint")}</p>

        <div className="flex flex-col gap-2">
          <Button variant="quiet" aria-pressed={overlay} className="self-start" onClick={() => setOverlay((v) => !v)}>
            {t("clock.inspect.overlay")}
          </Button>
          {overlay && (
            <div role="group" aria-label={t("clock.inspect.layersLabel")} className="flex flex-wrap gap-2">
              {LAYERS.map((layer) => (
                <button
                  key={layer}
                  type="button"
                  aria-pressed={layers[layer]}
                  onClick={() => setLayers((v) => ({ ...v, [layer]: !v[layer] }))}
                  className={cn(
                    "min-h-10 rounded-sm border px-3 text-sm font-semibold transition-colors duration-150",
                    layers[layer] ? "border-lake bg-lake-soft text-lake" : "border-line bg-paper text-ink-muted hover:border-ink",
                  )}
                >
                  {t(`clock.inspect.layers.${layer}`)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
