import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/ui/Button";

import hero from "./heroClock.json";

/**
 * Герой лендинга (docs/design.md): настоящий рисунок часов; по нажатию — слой «что увидел разбор».
 * Слой появляется за 200 мс (opacity), без самозапускающихся анимаций.
 */
export function HeroClock() {
  const { t } = useTranslation();
  const [overlay, setOverlay] = useState(false);
  const { size, strokes, circle, expected, numbers, hands } = hero;

  return (
    <figure className="flex flex-col items-center gap-4">
      <div className="w-full max-w-clock-figure">
        <svg viewBox={`0 0 ${size} ${size}`} className="h-auto w-full" role="img" aria-label={t("landing.heroAlt")}>
          <circle cx={size / 2} cy={size / 2} r={size / 2 - 2} fill="var(--color-paper)" />
          <g fill="none" stroke="var(--color-ink)" strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round">
            {strokes.map((pts, i) => (
              <polyline key={i} points={pts.map((p) => `${p[0]},${p[1]}`).join(" ")} />
            ))}
          </g>
          <g
            data-testid="hero-overlay"
            aria-hidden={!overlay}
            className="motion-safe:transition-opacity motion-safe:duration-200 ease-out"
            style={{ opacity: overlay ? 1 : 0 }}
          >
            <circle cx={circle.cx} cy={circle.cy} r={circle.r} fill="none" stroke="var(--color-lake)" strokeWidth={2} strokeDasharray="6 6" />
            {expected.map((e) => (
              <circle key={`e${e.n}`} cx={e.x} cy={e.y} r={3} fill="var(--color-ink-muted)" />
            ))}
            {numbers.map((n) => (
              <circle
                key={`n${n.n}`}
                cx={n.cx}
                cy={n.cy}
                r={15}
                fill="none"
                stroke={n.ok ? "var(--color-primary)" : "var(--color-apricot)"}
                strokeWidth={2.5}
              />
            ))}
            {hands.map((h) => (
              <line
                key={h.type}
                x1={circle.cx}
                y1={circle.cy}
                x2={h.x2}
                y2={h.y2}
                stroke="var(--color-lake)"
                strokeWidth={5}
                strokeLinecap="round"
                opacity={0.55}
              />
            ))}
          </g>
        </svg>
      </div>
      <Button variant="neutral" size="compact" aria-pressed={overlay} onClick={() => setOverlay((v) => !v)}>
        {overlay ? t("landing.heroHide") : t("landing.heroShow")}
      </Button>
      <figcaption className="max-w-clock-figure text-sm text-ink-muted">{t("landing.heroCaption")}</figcaption>
    </figure>
  );
}
