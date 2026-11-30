import { memo, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";

import { SEEK_STEP_MS } from "./config";
import { advance, buildTimeline, pointCountAt, prepareStrokes, REPLAY_SPEEDS, timeAtFraction, type ReplaySpeed } from "./replay";
import type { ClockInput } from "./types";

type PreparedStroke = ReturnType<typeof prepareStrokes>[number];

const Stroke = memo(function Stroke({ prepared, count }: { prepared: PreparedStroke; count: number }) {
  if (count === 0) return null;
  const { stroke: { points, undone }, svgPoints, pointEnds } = prepared;
  const tone = undone ? "ink-muted" : "ink";
  const color = `var(--color-${tone})`;
  const opacity = undone ? 0.45 : 1;
  const width = undone ? 2 : 3;
  if (count === 1) {
    const [x, y] = points[0]!;
    return <circle cx={x} cy={y} r={width / 2} fill={color} opacity={opacity} data-undone={undone || undefined} />;
  }
  return (
    <polyline
      points={count === points.length ? svgPoints : svgPoints.slice(0, pointEnds[count - 1])}
      stroke={color}
      strokeWidth={width}
      strokeDasharray={undone ? "4 5" : undefined}
      opacity={opacity}
      data-undone={undone || undefined}
    />
  );
});

/** Рисунок и наложение используют один viewBox в логических координатах записи. */
export function ClockReplay({ input, overlay }: { input: ClockInput; overlay: ReactNode }) {
  const { t } = useTranslation();
  const hintId = useId();
  const timeline = useMemo(() => buildTimeline(input), [input]);
  const strokes = useMemo(() => prepareStrokes(input.strokes), [input.strokes]);
  const initial = { timeline, time: timeline.end, playing: false, speed: 1 as ReplaySpeed };
  const [playback, setPlayback] = useState(initial);
  if (playback.timeline !== timeline) setPlayback(initial);

  const { time, playing, speed } = playback;
  const finished = time >= timeline.end;
  const seekable = timeline.duration > 0;
  const canPlay = seekable && strokes.length > 0;

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(tick);

    function tick(now: number) {
      const elapsed = Math.max(0, now - last);
      last = Math.max(last, now);
      setPlayback((current) => {
        if (!current.playing || current.speed !== speed || current.timeline !== timeline) return current;
        const next = advance(current.time, elapsed, speed, timeline);
        return next === current.time ? current : { ...current, time: next, playing: next < timeline.end };
      });
      frame = requestAnimationFrame(tick);
    }

    return () => cancelAnimationFrame(frame);
  }, [playing, speed, timeline]);

  const seek = (to: (time: number) => number) => {
    setPlayback((current) => {
      const target = Math.min(timeline.end, Math.max(timeline.start, to(current.time)));
      return { ...current, time: target, playing: current.playing && target < timeline.end };
    });
  };

  const segments = useMemo(() => timeline.segments.map((segment, i) => {
    const left = seekable ? ((segment.start - timeline.start) / timeline.duration) * 100 : 0;
    const width = seekable ? ((segment.end - segment.start) / timeline.duration) * 100 : 0;
    const tone = segment.kind === "ink"
      ? (segment.undone ? "bg-lake/35" : "bg-lake")
      : (segment.long ? "bg-apricot" : "bg-line");
    return (
      <span
        key={i}
        data-kind={segment.kind}
        data-long={segment.long || undefined}
        className={cn("absolute inset-y-1", tone, width === 0 && "min-w-px")}
        style={{ left: `${left}%`, width: `${width}%`, transform: width === 0 ? `translateX(${-left}%)` : undefined }}
      />
    );
  }), [seekable, timeline]);

  const seconds = Math.round(time - timeline.start) / 1000;
  const progress = seekable ? ((time - timeline.start) / timeline.duration) * 100 : 100;
  const { width, height } = input.canvas;
  return (
    <>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full rounded-md bg-paper" role="img" aria-label={t("clock.inspect.drawingAlt")}>
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          {strokes.map((stroke, index) => (
            <Stroke key={index} prepared={stroke} count={pointCountAt(stroke, time)} />
          ))}
        </g>
        {finished && !playing && overlay}
      </svg>
      {strokes.length === 0 && <p className="text-sm text-ink-muted">{t("clock.inspect.empty")}</p>}

      <div className="flex flex-col gap-3">
        <div className="grid justify-items-start gap-2">
          <Button
            variant="neutral"
            size="compact"
            block
            disabled={!canPlay}
            onClick={() => setPlayback((current) => ({
              ...current,
              time: !current.playing && current.time >= timeline.end ? timeline.start : current.time,
              playing: !current.playing,
            }))}
          >
            <span aria-hidden="true">{playing ? "⏸" : "▶"}</span>
            <span>{t(playing ? "clock.inspect.pause" : "clock.inspect.play")}</span>
          </Button>
          <div role="group" aria-label={t("clock.inspect.speedLabel")} className="inline-flex rounded-full border border-line bg-paper p-1">
            {REPLAY_SPEEDS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={speed === value}
                disabled={!canPlay}
                onClick={() => setPlayback((current) => ({ ...current, speed: value }))}
                className={cn(
                  "min-h-control-small min-w-control rounded-full px-3 text-sm font-semibold motion-safe:transition-colors motion-safe:duration-150 disabled:cursor-not-allowed disabled:bg-sage disabled:text-ink-muted",
                  speed === value ? "bg-lake text-on-primary enabled:hover:bg-ink" : "text-ink enabled:hover:bg-lake-soft",
                )}
              >
                {value}×
              </button>
            ))}
          </div>
        </div>

        <div
          role="slider"
          tabIndex={seekable ? 0 : -1}
          aria-disabled={!seekable || undefined}
          aria-label={t("clock.inspect.timeline")}
          aria-describedby={hintId}
          aria-valuemin={0}
          aria-valuemax={timeline.duration / 1000}
          aria-valuenow={Math.min(timeline.duration / 1000, seconds)}
          aria-valuetext={t("clock.inspect.elapsed", { seconds })}
          data-testid="replay-timeline"
          onClick={(event) => {
            if (!seekable) return;
            const { left, width } = event.currentTarget.getBoundingClientRect();
            if (width > 0) seek(() => timeAtFraction(timeline, (event.clientX - left) / width));
          }}
          onKeyDown={(event) => {
            if (!seekable) return;
            const step = Math.max(SEEK_STEP_MS, timeline.duration / 20);
            switch (event.key) {
              case "ArrowRight": case "ArrowUp": seek((value) => value + step); break;
              case "ArrowLeft": case "ArrowDown": seek((value) => value - step); break;
              case "PageUp": seek((value) => value + 2 * step); break;
              case "PageDown": seek((value) => value - 2 * step); break;
              case "Home": seek(() => timeline.start); break;
              case "End": seek(() => timeline.end); break;
              default: return;
            }
            event.preventDefault();
          }}
          className={cn(
            "relative h-control-small w-full touch-manipulation overflow-hidden rounded-sm bg-sage",
            seekable && "cursor-pointer ring-1 ring-control-line hover:ring-lake",
          )}
        >
          {segments}
          <span aria-hidden="true" className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${progress}%`, transform: `translateX(${-progress}%)` }} />
        </div>
        <p id={hintId} className="text-sm text-ink-muted">{t("clock.inspect.timelineHint")}</p>
      </div>
    </>
  );
}
