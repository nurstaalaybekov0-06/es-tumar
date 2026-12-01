import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { CartesianGrid, Line, LineChart, ReferenceArea, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import type { Schemas } from "@/api/client";

/** График индекса за 90 дней (ТЗ 6.1): линия, полоса 90–110, отметки ежемесячных проверок. Грузится лениво. */
const DAY_MS = 86_400_000;
const PERIOD = 90;

export default function IndexChart({ index, rid }: { index: Schemas["IndexOut"]; rid: string }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const format = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "short", timeZone: "UTC" });
  const valuesByDay = new Map(index.points.map((p) => [Date.parse(p.day), p.value == null ? null : Math.round(p.value)]));
  const checks = new Map(index.checks.map((c) => [Date.parse(c.day), c]));
  const end = Math.max(...valuesByDay.keys(), ...checks.keys());
  const start = end - (PERIOD - 1) * DAY_MS;
  const data = Array.from({ length: PERIOD }, (_, i) => {
    const day = start + i * DAY_MS;
    return { day, value: valuesByDay.get(day) ?? null };
  });
  const values = data.flatMap((d) => (d.value == null ? [] : [d.value]));
  const low = Math.max(40, Math.floor((Math.min(80, ...values) - 5) / 10) * 10);
  const high = Math.min(130, Math.ceil((Math.max(115, ...values) + 5) / 10) * 10);
  const ticks = Array.from({ length: (high - low) / 10 + 1 }, (_, i) => low + i * 10);
  return (
    <div className="h-56 w-full sm:h-64" aria-hidden="true">
      <ResponsiveContainer>
        <LineChart accessibilityLayer={false} data={data} margin={{ top: 22, right: 16, bottom: 0, left: -16 }}>
          <CartesianGrid stroke="var(--color-line)" vertical={false} />
          <ReferenceArea y1={90} y2={110} fill="var(--color-level-ok-bg)" fillOpacity={0.9} ifOverflow="hidden" />
          <XAxis dataKey="day" type="number" domain={[start, end]} scale="utc" tickFormatter={(d: number) => format.format(d)} minTickGap={28} stroke="var(--color-ink-muted)" fontSize={14} />
          <YAxis domain={[low, high]} ticks={ticks} stroke="var(--color-ink-muted)" fontSize={14} allowDecimals={false} />
          {Array.from(checks, ([day, check]) => (
            <ReferenceLine key={check.clock_test_id} x={day} stroke="var(--color-lake)" strokeDasharray="4 4" />
          ))}
          <Tooltip labelFormatter={(d) => format.format(Number(d))} />
          <Line type="monotone" dataKey="value" name={t("family.overview.indexTitle")} stroke="var(--color-primary)" strokeWidth={2.5} dot={{ r: 2 }} isAnimationActive={false} />
          {Array.from(checks, ([day, check]) => (
            <ReferenceDot
              key={check.clock_test_id} x={day} y={high - 4}
              shape={({ cx, cy }) => (
                <g className="cursor-pointer" onClick={() => void navigate(`/family/${rid}/tests/clock/${check.clock_test_id}`)}>
                  <circle cx={cx} cy={cy} r={16} fill="transparent" />
                  <circle cx={cx} cy={cy} r={5} fill="var(--color-lake)" />
                </g>
              )}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
