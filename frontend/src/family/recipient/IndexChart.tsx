import { useTranslation } from "react-i18next";
import { CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import type { Schemas } from "@/api/client";

/** График индекса за 90 дней (ТЗ 6.1): линия, полоса 90–110, отметки ежемесячных проверок. Грузится лениво. */
export default function IndexChart({ index }: { index: Schemas["IndexOut"] }) {
  const { i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "short" });
  const data = index.points.map((p) => ({ day: p.day, value: p.value == null ? null : Math.round(p.value) }));
  const values = data.flatMap((d) => (d.value == null ? [] : [d.value]));
  const low = Math.max(40, Math.floor((Math.min(80, ...values) - 5) / 10) * 10);
  const high = Math.min(130, Math.ceil((Math.max(115, ...values) + 5) / 10) * 10);
  const ticks = Array.from({ length: (high - low) / 10 + 1 }, (_, i) => low + i * 10);
  return (
    <div className="h-56 w-full sm:h-64" aria-hidden="true">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
          <CartesianGrid stroke="var(--color-line)" vertical={false} />
          <ReferenceArea y1={90} y2={110} fill="var(--color-level-ok-bg)" fillOpacity={0.9} ifOverflow="hidden" />
          <XAxis dataKey="day" tickFormatter={(d: string) => format.format(new Date(d))} minTickGap={32} stroke="var(--color-ink-muted)" fontSize={14} />
          <YAxis domain={[low, high]} ticks={ticks} stroke="var(--color-ink-muted)" fontSize={14} allowDecimals={false} />
          {index.checks.map((c) => (
            <ReferenceLine key={c.clock_test_id} x={c.day} stroke="var(--color-lake)" strokeDasharray="4 4" />
          ))}
          <Tooltip labelFormatter={(d) => format.format(new Date(String(d)))} />
          <Line type="monotone" dataKey="value" stroke="var(--color-primary)" strokeWidth={2.5} dot={false} connectNulls={false} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
